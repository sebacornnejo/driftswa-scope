"""Calcula un pedido: python calcular.py pedido.json carpeta
pedido.json: {id, name, spec}. Deja summary.bin, fields.bin y tracks.bin en la carpeta. Por la salida va «progreso N»;
si no se puede, termina con «falla CÓDIGO» (data, land, internal)."""
import hashlib, json, os, shutil, subprocess, sys, time, traceback
from concurrent.futures import ThreadPoolExecutor, as_completed
import numpy as np
from comun import *
import campo, corridas, datos, fisica, resultado as R

HILOS = {'opendrift': 3, 'parcels': 2}   # procesos por motor dentro de un pedido

class Falla(Exception): pass
def progreso(x): print('progreso', int(x), flush=True)

def tiempos(p):
    """Instante de llegada (past) o de salida (forecast), y último dato de cada fuente."""
    r = {f: datos.rango(f) for f in p['sources']}
    if any(b is None for _, b in r.values()): raise Falla('data')
    hasta = {f: b for f, (_, b) in r.items()}
    if p['mode'] == 'past':
        T = min(hasta.values())//3600*3600
        if any(a > T-max(p['back'])*3600 for a, _ in r.values()): raise Falla('data')
        return T, hasta
    t = leer_iso(p['start']); a, b = r['glorys']
    if t < max(a, seg(ahora())//3600*3600-(REGLAS['startBackHours']+72)*3600) or t+p['hours']*3600 > b: raise Falla('data')      # con margen: el pedido pudo esperar en la cola
    return t, hasta

def salidas(p, rng):
    """El primero de cada punto sale exactamente de ahí; los demás se reparten parejo en el círculo, sin caer en tierra."""
    ax, ay, tierra = campo.tierra(); lon, lat, punto = [], [], []
    seco = lambda x, y: tierra[np.clip(np.rint((y-ay[0])/campo.PASO).astype(int), 0, ay.size-1), np.clip(np.rint((x-ax[0])/campo.PASO).astype(int), 0, ax.size-1)]
    for g, q in enumerate(p['points']):
        n = q['n']; x, y = np.full(n, float(q['lon'])), np.full(n, float(q['lat'])); falta = np.arange(1, n)
        for _ in range(60):
            if not falta.size or p['radius'] == 0: break
            r = p['radius']*1000*np.sqrt(rng.random(falta.size)); a = 2*np.pi*rng.random(falta.size); nx = q['lon']+r*np.cos(a)/(fisica.M*np.cos(np.radians(q['lat']))); ny = q['lat']+r*np.sin(a)/fisica.M
            m = ~seco(nx, ny); x[falta[m]] = nx[m]; y[falta[m]] = ny[m]; falta = falta[~m]
        lon.append(x); lat.append(y); punto.append(np.full(n, g))
    lon, lat, punto = map(np.concatenate, (lon, lat, punto))
    if seco(lon, lat).all(): raise Falla('land')
    return lon, lat, punto

def motor(m, tareas, tope):
    r = subprocess.run([PY[m], '-W', 'ignore', os.path.join(AQUI, f'motor_{m}.py'), *[x for t in tareas for x in t]], capture_output=True, text=True, timeout=tope,
                       env={**os.environ, **{k: '1' for k in ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS', 'NUMBA_NUM_THREADS')}, 'MPLCONFIGDIR': os.path.join(TRABAJO, 'mpl')})
    if r.returncode: print(m, 'falló:', r.stderr[-1500:], file=sys.stderr, flush=True)
    v = [l.split()[-1] for l in r.stdout.splitlines() if l.startswith('listo')]; return v[-1] if v else None

def calcular(ident, nombre, p, dest):
    runs = corridas.validar(p); T, hasta = tiempos(p); s = p['sense']; past = p['mode'] == 'past'; avisos = set(); rng = np.random.default_rng(int(hashlib.sha256(ident.encode()).hexdigest()[:15], 16)); progreso(2)
    lon, lat, punto = salidas(p, rng); libres = np.concatenate([np.arange(q['n']) > 0 for q in p['points']]).astype('f8'); hmax = max(r['hours'] for r in runs)
    du, dv = fisica.sortear(rng, lon.size, hmax*3600//fisica.DT, p['diffusion'], p['noise'], REGLAS['noise']['days'], libres); t0, t1 = (T-hmax*3600, T) if past else (T, T+hmax*3600)
    pares = list(dict.fromkeys((r['source'], r['body']) for r in runs)); tmp = os.path.join(dest, 'tmp'); os.makedirs(tmp, exist_ok=True); medios, tareas = {}, {m: [] for m in p['models']}; ax, ay, _ = campo.tierra()
    ventana = lambda r: (T-r['hours']*3600, T) if past else (T, T+r['hours']*3600); salida = lambda r: T if (s == -1 or not past) else T-r['hours']*3600
    def preparar(par):
        f, c = par; t, la, lo, u, v = campo.armar(f, c, p, t0, t1, avisos); alto = campo.detencion(la, lo, u); nc = f'{tmp}/{f}.{c}.nc'
        for r in runs:
            k = (f, c, r['hours'])
            if (r['source'], r['body']) == par and k not in medios: medios[k] = campo.medio(t, la, lo, u, v, *ventana(r))
        campo.guardar(nc, t, la, lo, campo.extender(u), campo.extender(v))
        for r in runs:
            if (r['source'], r['body']) != par: continue
            paso = corridas.paso_salida(r['hours']); n = r['hours']*3600//fisica.DT; lote = f"{tmp}/{r['id']}.lote.npz"
            np.savez(lote, lon=lon, lat=lat, du=du[:n], dv=dv[:n], alto=alto, ax=ax, ay=ay, paso=[salida(r), s, n, paso//fisica.DT]); tareas[r['model']].append((r['hours'], nc, lote, f"{tmp}/{r['id']}.sal.npz"))
    with ThreadPoolExecutor(2) as ex:
        for i, _ in enumerate(ex.map(preparar, pares)): progreso(5+25*(i+1)/len(pares))
    versiones = {}; total = sum(h+48 for l in tareas.values() for h, *_ in l); hecho = 0; tope = 900
    with ThreadPoolExecutor(sum(HILOS.values())) as ex:
        fut = {}
        for m, l in tareas.items():
            grupos = [[] for _ in range(min(HILOS[m], len(l)))]                 # las largas primero, repartidas; dentro de cada proceso, juntas las que comparten campo
            for t in sorted(l, key=lambda t: -t[0]): min(grupos, key=lambda g: sum(x[0]+48 for x in g)).append(t)
            for g in grupos: fut[ex.submit(motor, m, [t[1:] for t in sorted(g, key=lambda t: t[1])], tope)] = (m, sum(t[0]+48 for t in g))
        for f in as_completed(fut):
            m, w = fut[f]; hecho += w; progreso(30+62*hecho/total)
            try: v = f.result(); versiones.update({m: v} if v else {})
            except subprocess.TimeoutExpired: print(m, 'tardó demasiado', file=sys.stderr, flush=True)
    orden = list(medios); orden.sort(key=lambda k: [(r['source'], r['body'], r['hours']) for r in runs].index(k)); idx = {k: i for i, k in enumerate(orden)}; fichas, tr = [], []
    for r in runs:
        paso = corridas.paso_salida(r['hours']); base = dict(r, ok=False, start=iso(salida(r)), sense=s, step=paso, nt=r['hours']*3600//paso+1, n=int(lon.size), field=idx[r['source'], r['body'], r['hours']], stats=None, lead=[], leadWhy=[], spread=[]); f = f"{tmp}/{r['id']}.sal.npz"
        if os.path.exists(f):
            with np.load(f) as d: x, y, fin, por = d['lon'], d['lat'], d['fin'], d['por']
            if x.shape != (lon.size, base['nt']) or not (np.isfinite(x).all() and np.isfinite(y).all()): print(r['id'], 'salida inválida', x.shape, file=sys.stderr)
            else: a, b, c = R.guia(x, y, fin, por, punto); base.update(ok=True, stats=R.cuentas(x, y, fin, por, punto, paso), lead=a, leadWhy=b, spread=c); tr.append((r['id'], x, y, fin, por, punto))
        fichas.append(base)
    if not tr: raise Falla('internal')
    if len(tr) < len(runs): avisos.add('failed')
    # una sola posición: el punto cae en tierra o donde esa fuente no tiene datos
    if any(w and len(l) == 2 for q in fichas if q['ok'] for l, w in zip(q['lead'], q['leadWhy'])): avisos.add('land')
    quien = dict(hasta)
    if past and time.time()-T > 3*86400: avisos.add('stale')
    if 'glorys' in hasta and (p['tide'] or p['stokes']) and 'surface' not in avisos: quien['surface'] = datos.rango('superficie')[1]
    x = dict(v=1, id=ident, name=nombre, spec=p, generated=iso(time.time()), through={k: iso(v) for k, v in quien.items()}, runs=fichas, warnings=sorted(avisos), versions=versiones)
    dia = str(fecha(T).date()); partes = dict(summary=R.resumen(x), tracks=R.trayectorias(tr), fields=R.campos([('.'.join(map(str, k)), dia, *medios[k]) for k in orden]))
    for k, b in partes.items(): escribir(os.path.join(dest, k+'.bin'), b)
    shutil.rmtree(tmp, ignore_errors=True); progreso(95); return x

def main():
    fisica.morir_con_padre()
    f, dest = sys.argv[1:3]; q = leer_json(f); os.makedirs(dest, exist_ok=True)
    try: calcular(q['id'], q['name'], q['spec'], dest)
    except Falla as e: print('falla', e, flush=True); sys.exit(2)
    except (datos.FaltanDatos, FileNotFoundError): traceback.print_exc(); print('falla data', flush=True); sys.exit(2)
    except Exception: traceback.print_exc(); print('falla internal', flush=True); sys.exit(2)

if __name__ == '__main__': main()
