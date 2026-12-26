"""Camino completo con el buzón local, incluidos los cortes: python pruebas/servicio.py"""
import base64, datetime as D, gzip, hashlib, json, os, signal, shutil, subprocess, sys, tempfile, time
import requests
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
A = os.path.dirname(os.path.abspath(__file__)); R = os.path.dirname(A); W = tempfile.mkdtemp(prefix='servicio-', dir=os.path.join(R, 'trabajo')); P = 5199; U = f'http://127.0.0.1:{P}/v1'; NODE = os.path.expanduser('~/miniconda3/envs/openclaw/bin/node'); mal = 0
env = dict(os.environ, DRIFTSWA_BUZON=f'http://127.0.0.1:{P}', DRIFTSWA_SECRETO='local', DRIFTSWA_TRABAJO=W+'/estado', DRIFTSWA_ALMACEN=os.path.join(R, 'almacen'), ARCHIVO=W+'/buzon.sqlite'); log = open(W+'/servicio.log', 'a')
buzon = lambda: subprocess.Popen([NODE, R+'/buzon/local.mjs', str(P)], env=env, stdout=log, stderr=log); servicio = lambda: subprocess.Popen([sys.executable, '-W', 'ignore', R+'/pipeline/atender.py'], env=env, stdout=log, stderr=log)
def ver(c, que, *x):
    global mal; mal += not c; print('  ok ' if c else ' MAL ', que, *x, flush=True)
def esperar(f, s, cada=.5):
    t = time.time()
    while time.time()-t < s:
        try:
            r = f()
            if r: return r
        except requests.RequestException: pass
        time.sleep(cada)
    return None
base = dict(v=1, mode='past', points=[dict(lon=-56, lat=-38.5, n=8)], radius=5, diffusion=10, noise=.1, back=[24], sense=1, start=None, hours=0, sources=['globcurrent'], ekman=True, tide=True, stokes=False, bodies=['w15'], models=['parcels']); dueños = {}
def nuevo(nombre, lock=None, veces=1, **k):
    d = os.urandom(16).hex(); q = dict(name=nombre, spec={**base, **k}, owner=hashlib.sha256(d.encode()).hexdigest(), **({'lock': lock} if lock else {})); ids = set()
    for _ in range(veces): r = requests.post(U+'/jobs', json=q, timeout=10); r.raise_for_status(); ids.add(r.json()['id'])
    i = ids.pop(); dueños[i] = d; ver(not ids, 'enviado:', nombre, f'({veces} veces, un solo pedido)' if veces > 1 else ''); return i
ficha = lambda i: requests.get(f'{U}/jobs/{i}', timeout=10).json(); fin = lambda i, s=90: esperar(lambda: (lambda j: j if j.get('state') in ('ready', 'failed') else None)(ficha(i)), s) or ficha(i); parte = lambda i, k: requests.get(f'{U}/jobs/{i}/{k}', timeout=20)
b = buzon(); s = None
try:
    ver(esperar(lambda: requests.get(U+'/status', timeout=2).ok, 15), 'buzón arriba'); s = servicio(); e = esperar(lambda: (lambda x: x if x['seen'] else None)(requests.get(U+'/status', timeout=5).json()), 25); ver(e and set(e['sources']) == {'duacs', 'globcurrent', 'glorys', 'surface'}, 'estado publicado', list((e or {}).get('sources', {})), [n['id'] for n in (e or {}).get('notices', [])])
    clave, sal = os.urandom(32), os.urandom(16); t0 = time.time(); abierto = nuevo('Abierto', veces=2); cerrado = nuevo('Cerrado', lock=dict(salt=base64.b64encode(sal).decode(), key=base64.b64encode(clave).decode())); tierra = nuevo('Tierra', points=[dict(lon=-62, lat=-37, n=3)], radius=1)
    j = fin(abierto); ver(j['state'] == 'ready', 'pedido abierto listo en', f'{time.time()-t0:.0f} s', j.get('bytes')); x = json.loads(gzip.decompress(parte(abierto, 'summary').content)); ver(x['id'] == abierto and x['runs'][0]['ok'] and x['spec']['noise'] == .1, 'resumen legible'); ver(all(len(parte(abierto, k).content) == j['bytes'][k] for k in ('summary', 'tracks', 'fields')), 'tamaños')
    j = fin(cerrado); c = parte(cerrado, 'summary').content; abre = lambda k, i=cerrado: AESGCM(k).decrypt(c[:12], c[12:], f'{i}/summary'.encode()); ver(j['state'] == 'ready' and 'brief' not in j and json.loads(gzip.decompress(abre(clave)))['id'] == cerrado, 'pedido cerrado: se abre con su clave y la ficha no muestra puntos')
    try: abre(os.urandom(32)); ver(False, 'clave ajena')
    except Exception: ver(b'\x1f\x8b' != c[:2], 'con otra clave no se abre')
    j = fin(tierra); ver(j['state'] == 'failed' and j['fail'] == 'land', 'punto en tierra:', j['state'], j.get('fail'))
    # borrado mientras se calcula
    largo = dict(back=[360], bodies=['w0', 'w15'], models=['opendrift']); i = nuevo('Borrado', **largo); ver(esperar(lambda: ficha(i)['state'] == 'running', 25), 'empezó el largo'); ver(requests.delete(f'{U}/jobs/{i}', headers={'X-Owner': dueños[i]}, timeout=10).status_code == 204, 'borrado en pleno cálculo')
    # corte del servicio en pleno cálculo
    i = nuevo('Corte', **largo); ver(esperar(lambda: ficha(i)['state'] == 'running' and ficha(i)['progress'] > 0, 60), 'otro largo en curso', ficha(i)['progress']); s.send_signal(signal.SIGKILL); s.wait(); huerfanos = subprocess.run(['pgrep', '-f', W], capture_output=True, text=True).stdout.split(); s = servicio(); t0 = time.time()
    ver(esperar(lambda: ficha(i)['state'] == 'running' and s.poll() is None, 25), f'servicio muerto de golpe: el pedido se retoma en {time.time()-t0:.0f} s')
    # caída del buzón mientras calcula
    time.sleep(3); b.terminate(); b.wait(); time.sleep(12); b = buzon(); j = fin(i, 120); ver(j['state'] == 'ready', 'buzón caído 12 s: el resultado llega igual', j['state'], f'{time.time()-t0:.0f} s'); t = subprocess.run([sys.executable, '-W', 'ignore', R+'/pipeline/atender.py'], env=env, capture_output=True, timeout=20); ver(t.returncode == 0, 'un segundo servicio no arranca')
    s.terminate(); s.wait(20); ver(not os.listdir(W+'/estado/pedidos'), 'no quedan restos de pedidos en disco')
finally:
    for p in (s, b):
        if p and p.poll() is None: p.terminate()
time.sleep(1); quedan = subprocess.run(['pgrep', '-af', W], capture_output=True, text=True).stdout; ver(not quedan, 'no quedan procesos', quedan[:300]); txt = open(W+'/servicio.log').read(); ver(base64.b64encode(clave).decode() not in txt and 'Cerrado' not in txt, 'el registro no guarda nombres ni claves')
if mal: print(txt[-2500:])
else: shutil.rmtree(W)
print('MAL' if mal else 'todo bien', mal); sys.exit(bool(mal))
