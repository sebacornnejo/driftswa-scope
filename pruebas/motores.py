"""Los dos motores contra una integración propia de referencia, con altimetría real.
   python pruebas/motores.py CARPETA"""
import os, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
import numpy as np
A = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.join(A, '../pipeline'))
from comun import *; import campo, datos, fisica
dest = sys.argv[1]; os.makedirs(dest, exist_ok=True); mal = 0
def ver(c, que, *x):
    global mal; mal += not c; print('  ok ' if c else ' MAL ', que, *x, flush=True)
b = datos.rango('duacs')[1]; a = b-10*86400; t, la, lo, u, v = campo.armar('duacs', 'w0', {}, a, b); ax, ay, _ = campo.tierra(); alto = campo.detencion(la, lo, u); u, v = campo.extender(u), campo.extender(v)
campo.guardar(f'{dest}/c.nc', t, la, lo, u, v); print('campo', u.shape, 'agua', round(float((alto == 0).mean()), 3), 'tierra', round(float((alto == 1).mean()), 3), 'sin dato', round(float((alto == 2).mean()), 3))
rng = np.random.default_rng(1); n = 300; j, i = np.where(alto == 0); k = rng.integers(0, j.size, n); x0, y0 = ax[i[k]], ay[j[k]]
def ref(x, y, t0, s, pasos, du, dv, sub=6):
    """RK4 con paso de 5 minutos e interpolación bilineal en espacio y lineal en tiempo, escrita aparte."""
    x, y = x.astype('f8').copy(), y.astype('f8').copy(); h = fisica.DT/sub*s; T = float(t0); vivo = np.ones(x.size, bool); fin = np.zeros((2, x.size))
    def vel(T, x, y):
        q = np.clip((T-t[0])/(t[1]-t[0]), 0, t.size-1-1e-9); m = int(q); w = q-m; fx = np.clip((x-lo[0])/(lo[1]-lo[0]), 0, lo.size-1.001); fy = np.clip((y-la[0])/(la[1]-la[0]), 0, la.size-1.001); I, J = fx.astype(int), fy.astype(int); p, r = fx-I, fy-J; o = []
        for z in (u, v):
            g = lambda K: (z[K, J, I]*(1-p)+z[K, J, I+1]*p)*(1-r)+(z[K, J+1, I]*(1-p)+z[K, J+1, I+1]*p)*r; o.append(np.nan_to_num(g(m)*(1-w)+g(m+1)*w))
        return o[0]/(fisica.M*np.cos(np.radians(y))), o[1]/fisica.M
    for K in range(pasos):
        for _ in range(sub):
            k1 = vel(T, x, y); k2 = vel(T+h/2, x+h/2*k1[0], y+h/2*k1[1]); k3 = vel(T+h/2, x+h/2*k2[0], y+h/2*k2[1]); k4 = vel(T+h, x+h*k3[0], y+h*k3[1])
            x = np.where(vivo, x+h/6*(k1[0]+2*k2[0]+2*k3[0]+k4[0]), x); y = np.where(vivo, y+h/6*(k1[1]+2*k2[1]+2*k3[1]+k4[1]), y); T += h
        x = np.where(vivo, x+du[K]/(fisica.M*np.cos(np.radians(y))), x); y = np.where(vivo, y+dv[K]/fisica.M, y)
        ii, jj = np.rint((x-ax[0])/(ax[1]-ax[0])).astype(int), np.rint((y-ay[0])/(ay[1]-ay[0])).astype(int); vivo &= alto[np.clip(jj, 0, ay.size-1), np.clip(ii, 0, ax.size-1)] == 0
    return x, y
km = lambda x, y, X, Y: 6371*np.hypot(np.radians(x-X)*np.cos(np.radians((y+Y)/2)), np.radians(y-Y))
casos = {}
for nombre, s, K, sg in (('adelante', 1, 0, 0), ('atras', -1, 0, 0), ('con_azar', 1, 10., .1)):
    pasos = 480; du, dv = fisica.sortear(np.random.default_rng(7), n, pasos, K, sg, 3, np.ones(n)); t0 = a if s == 1 else b
    np.savez(f'{dest}/{nombre}.npz', lon=x0, lat=y0, du=du, dv=dv, alto=alto, ax=ax, ay=ay, paso=[t0, s, pasos, 6]); casos[nombre] = ref(x0, y0, t0, s, pasos, du, dv)
def lanzar(motor): t1 = time.time(); return motor, subprocess.run([PY[motor], '-W', 'ignore', os.path.join(A, f'../pipeline/motor_{motor}.py'), *[z for c in casos for z in (f'{dest}/c.nc', f'{dest}/{c}.npz', f'{dest}/{motor}_{c}.npz')]], capture_output=True, text=True), time.time()-t1
for motor, r, seg_ in ThreadPoolExecutor(2).map(lanzar, ('opendrift', 'parcels')):
    print(motor, f'{seg_:.0f} s', r.stdout.replace('\n', ' ')[-200:]); ver(r.returncode == 0, 'corre', r.stderr[-900:] if r.returncode else '')
    if r.returncode: continue
    for c, (X, Y) in casos.items():
        d = np.load(f'{dest}/{motor}_{c}.npz'); e = km(d['lon'][:, -1], d['lat'][:, -1], X, Y); m = km(x0, y0, X, Y)
        ver(np.median(e) < 1 and np.percentile(e, 90) < 6, c, f'recorrido mediano {np.median(m):.0f} km · error mediano {np.median(e):.2f}, p90 {np.percentile(e, 90):.2f} km · detenidos', np.bincount(d['por'], minlength=3))
print('MAL' if mal else 'todo bien', mal); sys.exit(bool(mal))
