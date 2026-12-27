#!/usr/bin/env bash
# Lo que llama cron cada tres horas: baja las corrientes nuevas y borra las viejas. Si no hay nada nuevo, termina en segundos.
set -Eeuo pipefail
RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "$RAIZ/registro" "$RAIZ/estado"; LOG="$RAIZ/registro/datos.log"
exec 9>"$RAIZ/estado/datos.candado"; flock -n 9 || { echo "Ya hay una descarga en marcha" >&2; exit 0; }
[[ -f "$LOG" && $(stat -c %s "$LOG") -gt 1000000 ]] && { tail -c 500000 "$LOG" > "$LOG.tmp"; mv "$LOG.tmp" "$LOG"; }
export HDF5_USE_FILE_LOCKING=FALSE PYTHONDONTWRITEBYTECODE=1 OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1
# Los archivos temporales, en carpeta propia: /tmp es del sistema, lo usan todos y puede llenarse
export TMPDIR="$RAIZ/estado/tmp"; mkdir -p "$TMPDIR"
find "${TMPDIR:?}" -mindepth 1 -mtime +2 -delete 2>/dev/null || true      # restos de un corte de luz
echo "== $(date '+%F %H:%M')" >>"$LOG"
nice -n 10 timeout -k 60 2h "$HOME/miniconda3/envs/opendrift/bin/python" -W ignore "$RAIZ/pipeline/datos.py" >>"$LOG" 2>&1
