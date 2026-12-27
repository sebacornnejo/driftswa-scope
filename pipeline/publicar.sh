#!/usr/bin/env bash
# Publica la app compilada (app/) en la rama gh-pages, siempre como un único commit. Solo hace falta cuando cambia la app:
# los pedidos y los resultados viajan por el buzón.
set -Eeuo pipefail
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; RAIZ="$(dirname "$AQUI")"
REPO="${REPO:-git@github.com:sebacornnejo/driftswa-scope.git}"
WEB="${WEB:-https://sebacornnejo.github.io/driftswa-scope}"
PUB="$RAIZ/publicacion"
export GIT_DIR="$RAIZ/.git-publicacion" GIT_WORK_TREE="$PUB"
export GIT_SSH_COMMAND="ssh -i $HOME/.ssh/driftswa_scope -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=30 -o UserKnownHostsFile=$AQUI/github_host -o StrictHostKeyChecking=yes -o CheckHostIP=no"
export GIT_AUTHOR_NAME="sebacornnejo" GIT_AUTHOR_EMAIL="121766445+sebacornnejo@users.noreply.github.com"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
# Los archivos temporales, en carpeta propia: /tmp es del sistema, lo usan todos y puede llenarse
export TMPDIR="$RAIZ/estado/tmp"; mkdir -p "$TMPDIR"
mkdir -p "$RAIZ/registro"; exec 8>"$RAIZ/registro/.publicar"
flock -w 600 8 || { echo "Hay otra publicación en marcha" >&2; exit 1; }

[[ -f "$RAIZ/web/dist/index.html" ]] || { echo "Falta compilar: cd web && npm run build" >&2; exit 1; }
rm -rf "$PUB" "$GIT_DIR"; mkdir -p "$PUB"; cp -a "$RAIZ/web/dist/." "$PUB/"; touch "$PUB/.nojekyll"
# nada privado en lo que se sube: ni la clave del buzón, ni rutas ni nombre del servidor
if grep -rIlE "/home/|/datos/|Bearer [A-Za-z0-9]{12}|@[a-z.]*uba\.ar|BEGIN [A-Z ]*PRIVATE" "$PUB"; then echo "La app compilada contiene datos privados: no se publica" >&2; exit 1; fi
if [[ -f "$HOME/.config/driftswa/buzon.json" ]]; then
  PYTHONDONTWRITEBYTECODE=1 python3 - "$PUB" "$AQUI" <<'P'
import glob, json, os, sys
c = json.load(open(os.path.expanduser('~/.config/driftswa/buzon.json')))['secreto'].encode()
mal = [f for f in glob.glob(sys.argv[1]+'/**/*', recursive=True) if os.path.isfile(f) and c in open(f, 'rb').read()]
if mal: sys.exit('La app contiene la clave del buzón: no se publica')
sys.path.insert(0, sys.argv[2]); import accesos
privados = [x.encode() for x in [*(accesos.leer_lista() or [[]])[0], *(accesos.cuenta() or [])]]
mal = [f for f in glob.glob(sys.argv[1]+'/**/*', recursive=True) if os.path.isfile(f) and any(p in open(f, 'rb').read() for p in privados)]
sys.exit('La app contiene un correo o una clave privada: no se publica' if mal else 0)
P
fi
git init -q; git add -A; COMMIT="$(git commit-tree "$(git write-tree)" -m "Aplicación web")"
for i in 1 2 3; do
  git push -q -f "$REPO" "$COMMIT:refs/heads/gh-pages" && break
  [[ $i == 3 ]] && { echo "No se pudo subir a GitHub" >&2; exit 1; }; sleep $((20 * i))
done
echo "subido: $(du -sh "$PUB" | cut -f1) en $(find "$PUB" -type f | wc -l) archivos"
for i in $(seq 1 30); do
  curl -fsS -m 20 "$WEB/index.html?t=$RANDOM$i" 2>/dev/null | cmp -s - "$PUB/index.html" && { echo "en línea: $WEB/"; exit 0; }
  sleep 15
done
echo "Subido, pero la web todavía no lo muestra" >&2; exit 1
