#!/usr/bin/env bash
# Lo que llama cron cada minuto: mantiene andando el servicio que atiende los pedidos.
# Si ya hay uno, sale sin cargar nada. Si el servidor se reinicia, vuelve solo en menos de un minuto.
set -Eeuo pipefail
RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[[ -f "$HOME/.config/driftswa/buzon.json" ]] || exit 0
mkdir -p "$RAIZ/registro" "$RAIZ/estado"; LOG="$RAIZ/registro/servicio.log"
exec 9>"$RAIZ/estado/servicio.candado"; flock -n 9 || exit 0
[[ -f "$LOG" && $(stat -c %s "$LOG") -gt 2000000 ]] && { tail -c 1000000 "$LOG" > "$LOG.tmp"; mv "$LOG.tmp" "$LOG"; }
export HDF5_USE_FILE_LOCKING=FALSE PYTHONDONTWRITEBYTECODE=1 OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1
# Los archivos temporales, en carpeta propia: /tmp es del sistema, lo usan todos y puede llenarse
export TMPDIR="$RAIZ/estado/tmp"; mkdir -p "$TMPDIR"
exec nice -n 10 "$HOME/miniconda3/envs/opendrift/bin/python" -W ignore "$RAIZ/pipeline/atender.py" >>"$LOG" 2>&1
