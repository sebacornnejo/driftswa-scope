"""Rutas, reglas y utilidades que comparten todos los scripts."""
import datetime as D, json, os, sys

AQUI = os.path.dirname(os.path.abspath(__file__)); RAIZ = os.path.dirname(AQUI); BASE = os.path.dirname(RAIZ)
ALMACEN = os.path.abspath(os.environ.get('DRIFTSWA_ALMACEN') or os.path.join(RAIZ, 'almacen'))
TRABAJO = os.path.abspath(os.environ.get('DRIFTSWA_TRABAJO') or os.path.join(RAIZ, 'estado'))
ALTI = os.environ.get('DRIFTSWA_ALTI') or os.path.join(BASE, 'SPASSO_SWA/Data/ALTI/cmems_obs-sl_glo_phy-ssh_nrt_allsat-l4-duacs-0.125deg_P1D')
MDT = os.path.join(BASE, 'SPASSO_SWA/Data/MDT/mdt_cnes_cls18_atlantico_sur.nc')
ENVS = os.environ.get('CONDA_ENVS', os.path.expanduser('~/miniconda3/envs'))
PY = {k: f'{ENVS}/{k}/bin/python' for k in ('opendrift', 'parcels', 'spasso')}
REGLAS = json.load(open(os.path.join(RAIZ, 'reglas.json'), encoding='utf-8'))
OESTE, SUR, ESTE, NORTE = REGLAS['region']
UTC = D.timezone.utc

ahora = lambda: D.datetime.now(UTC).replace(tzinfo=None)
seg = lambda t: int((t-D.datetime(1970, 1, 1)).total_seconds())
fecha = lambda s: D.datetime(1970, 1, 1)+D.timedelta(seconds=int(s))
iso = lambda s: fecha(s).strftime('%Y-%m-%dT%H:%M:%SZ')
leer_iso = lambda s: seg(D.datetime.strptime(s, '%Y-%m-%dT%H:%M:%SZ'))

def decir(*a): print(D.datetime.now().strftime('%H:%M:%S'), *a, flush=True)

def escribir(f, b):
    """Atómico y a prueba de cortes de luz: o queda entero o queda el anterior."""
    os.makedirs(os.path.dirname(f), exist_ok=True); tmp = f'{f}.{os.getpid()}.tmp'
    with open(tmp, 'wb') as h: h.write(b); h.flush(); os.fsync(h.fileno())
    os.replace(tmp, f)

def guardar_json(f, x): escribir(f, json.dumps(x, ensure_ascii=False, separators=(',', ':')).encode())

def leer_json(f, falta=None):
    try:
        with open(f, encoding='utf-8') as h: return json.load(h)
    except (OSError, ValueError): return falta
