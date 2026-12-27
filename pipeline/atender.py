"""Atiende los pedidos: pregunta al buzón, calcula y devuelve los resultados. Solo sale hacia afuera.

El cron lo lanza cada minuto; si ya hay uno andando, no hace nada. Se reinicia solo cuando cambia el código.
La dirección y la clave del buzón están en ~/.config/driftswa/buzon.json (lo escribe buzon/desplegar.py) y nunca se muestran."""
import fcntl, glob, os, shutil, signal, subprocess, sys, tempfile, threading, time
import requests
from comun import *
import resultado
from accesos import Accesos

A_LA_VEZ, CADA, LATIDO, TOPE = 2, 10, int(os.environ.get('DRIFTSWA_LATIDO') or 60), 1080     # pedidos juntos; segundos entre consultas y entre latidos; segundos por pedido (antes de que el buzón lo dé por perdido)
PARTES = ('summary', 'fields', 'tracks')

class Buzon:
    def __init__(s):
        c = leer_json(os.path.expanduser('~/.config/driftswa/buzon.json'), {}); s.url = (os.environ.get('DRIFTSWA_BUZON') or c.get('url') or '').rstrip('/'); clave = os.environ.get('DRIFTSWA_SECRETO') or c.get('secreto')
        if not s.url or not clave: decir('falta configurar el buzón'); sys.exit(0)
        s.clave = clave; s.cab = {'Authorization': f'Bearer {clave}', 'User-Agent': 'driftswa-calculo/1'}
    def pedir(s, metodo, ruta, intentos=1, **k):
        for i in range(intentos):
            try:
                r = requests.request(metodo, f'{s.url}/v1/worker/{ruta}', headers=s.cab, timeout=(10, 90), allow_redirects=False, **k)
                if r.ok: return r.json() if r.content else {}
                if r.status_code < 500 and r.status_code != 429: raise Rechazo(r.status_code)
                que = f'respuesta {r.status_code}'
            except (requests.RequestException, ValueError) as e: que = type(e).__name__
            if i+1 < intentos: time.sleep(min(60, 3*2**i))
        raise SinBuzon(que)

class Rechazo(Exception): pass
class SinBuzon(Exception): pass

class Servicio:
    def __init__(s):
        s.b = Buzon(); s.accesos = Accesos(s.b, s.b.clave); s.vivos = {}; s.fin = threading.Event(); s.fallas = []; s.llave = threading.Lock(); s.codigo = s.huella()
        s.zona = os.path.join(TRABAJO, 'pedidos'); shutil.rmtree(s.zona, ignore_errors=True); os.makedirs(s.zona, mode=0o700)
    @staticmethod
    def huella(): return sorted((f, os.path.getmtime(f)) for f in [*glob.glob(AQUI+'/*.py'), os.path.join(RAIZ, 'reglas.json')])

    def estado(s):
        e = leer_json(os.path.join(ALMACEN, 'estado.json'), dict(sources={}, notices=[])); av = [n for n in e['notices']]
        if time.time()-leer_iso(e.get('at', '1970-01-01T00:00:00Z')) > 30*3600: av.append(dict(id='st-datos', level='error', code='download'))
        s.fallas = [t for t in s.fallas if time.time()-t < 6*3600]
        if len(s.fallas) >= 3: av.append(dict(id='st-calculo', level='warn', code='compute'))
        for n in leer_json(os.path.join(RAIZ, 'avisos.json'), []):          # avisos escritos a mano
            if isinstance(n, dict) and isinstance(n.get('text'), dict): av.append(dict(id=str(n.get('id', 'manual')), level=n.get('level', 'info'), code='manual', text=n['text']))
        return dict(sources=e['sources'], notices=av+s.accesos.aviso(), **s.accesos.personas())

    def atender(s, q):
        i = q['id']; t0 = time.time(); c = tempfile.mkdtemp(prefix=i[:6]+'-', dir=s.zona); clave = (q.get('lock') or {}).get('key'); avisado = [0, 0.]
        def informar(x):
            if time.time()-avisado[1] < 4 or x <= avisado[0]: return
            avisado[:] = [x, time.time()]
            try: s.b.pedir('POST', f'jobs/{i}', json=dict(progress=x))
            except SinBuzon: pass
        try:
            guardar_json(c+'/pedido.json', dict(id=i, name=q['name'], spec=q['spec'])); falla = 'internal'
            with open(c+'/error.txt', 'w') as err:
                p = subprocess.Popen([PY['opendrift'], '-W', 'ignore', AQUI+'/calcular.py', c+'/pedido.json', c+'/sal'], stdout=subprocess.PIPE, stderr=err, text=True, start_new_session=True)
                with s.llave: s.vivos[i] = p
                reloj = threading.Timer(TOPE, s.cortar, (p,)); reloj.start()
                try:
                    for l in p.stdout:
                        l = l.split()
                        if l[:1] == ['progreso']: informar(int(l[1]))
                        elif l[:1] == ['falla']: falla = l[1]
                    p.wait()
                finally: reloj.cancel(); s.cortar(p)
            if s.fin.is_set(): return
            if p.returncode:
                if time.time()-t0 >= TOPE: falla = 'timeout'
                if falla in ('internal', 'timeout'): s.fallas.append(time.time())
                decir(i[:6], 'no se pudo:', falla, f'({p.returncode})', '|', open(c+'/error.txt').read()[-600:].replace('\n', ' ⏎ ')); s.b.pedir('POST', f'jobs/{i}', 8, json=dict(state='failed', fail=falla)); return
            bytes_ = {}
            for k in PARTES:
                with open(f'{c}/sal/{k}.bin', 'rb') as h: b = h.read()
                if clave: b = resultado.cifrar(b, clave, i, k)
                s.b.pedir('PUT', f'jobs/{i}/{k}', 8, data=b); bytes_[k] = len(b)
            s.b.pedir('POST', f'jobs/{i}/done', 8, json=dict(bytes=bytes_)); decir(i[:6], f'listo en {time.time()-t0:.0f} s,', sum(bytes_.values())//1024, 'KB', '(cerrado)' if clave else '')
        except Rechazo as e: decir(i[:6], 'el buzón ya no lo espera', e)          # lo borraron mientras se calculaba
        except SinBuzon as e: decir(i[:6], 'no se pudo entregar:', e)
        except Exception as e:
            s.fallas.append(time.time()); decir(i[:6], 'error', repr(e)[:300])
            try: s.b.pedir('POST', f'jobs/{i}', 4, json=dict(state='failed', fail='internal'))
            except (Rechazo, SinBuzon): pass
        finally:
            shutil.rmtree(c, ignore_errors=True)
            with s.llave: s.vivos.pop(i, None)

    @staticmethod
    def cortar(p):
        """El cálculo y sus motores comparten grupo de procesos."""
        try: os.killpg(p.pid, signal.SIGKILL)
        except ProcessLookupError: pass

    def terminar(s, *_):
        s.fin.set()
        for p in list(s.vivos.values()): s.cortar(p)

    def correr(s):
        for x in (signal.SIGTERM, signal.SIGINT): signal.signal(x, s.terminar)
        latido = 0.; caido = 0; primera = True; hilos = []; correo = None; decir('atendiendo')
        while not s.fin.is_set():
            hilos = [h for h in hilos if h.is_alive()]
            if correo and not correo.is_alive(): correo = None
            if not hilos and not correo and s.huella() != s.codigo: decir('cambió el código: me reinicio'); break
            try:
                if time.time()-latido >= LATIDO: s.b.pedir('POST', 'beat', json=s.estado()); latido = time.time()
                libres = A_LA_VEZ-len(hilos)
                if s.huella() == s.codigo:
                    # al arrancar no hay nada calculándose: lo que figure en curso es de antes de un corte
                    r = s.b.pedir('POST', 'claim', json=dict(max=libres, **({'fresh': True} if primera else {})))
                    for q in r['jobs']:
                        decir(q['id'][:6], 'empieza,', 'intento', q.get('tries')); h = threading.Thread(target=s.atender, args=(q,), daemon=True); h.start(); hilos.append(h)
                    primera = False
                    # aunque los cálculos estén ocupados; mientras se envían unos, los siguientes esperan en el buzón
                    if r.get('asks') and not correo: correo = threading.Thread(target=s.accesos.atender, args=(r['asks'], s.fin), daemon=True); correo.start()
                if caido: decir(f'el buzón volvió después de {caido} intentos'); caido = 0
            except SinBuzon as e:
                caido += 1
                if caido in (1, 10, 100, 1000): decir('sin contacto con el buzón:', e)
            except Rechazo as e: decir('el buzón rechazó la clave o el pedido:', e); caido += 1
            s.fin.wait(min(120, CADA*max(1, caido)))
        for h in [*hilos, *([correo] if correo else [])]: h.join(10)

def main():
    os.makedirs(TRABAJO, exist_ok=True); h = open(os.path.join(TRABAJO, 'atender.lock'), 'w')
    try: fcntl.flock(h, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError: return
    os.nice(10); Servicio().correr()

if __name__ == '__main__': main()
