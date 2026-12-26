"""Revisa los resultados de un pedido ya calculado: python pruebas/resultados.py CARPETA…  (formato, física y acuerdo entre motores)"""
import gzip, json, os, struct, sys
import numpy as np
A = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.join(A, '../pipeline')); import codec, resultado as R
mal = 0
def ver(c, que, *x):
    global mal; mal += not c; print('  ok ' if c else ' MAL ', que, *x)
for d in sys.argv[1:]:
    s, tr, fi = (gzip.decompress(open(f'{d}/{k}.bin', 'rb').read()) for k in ('summary', 'tracks', 'fields')); s = json.loads(s); n = struct.unpack('<I', tr[:4])[0]; cab = json.loads(tr[4:4+n]); p = 4+n; T = {}
    for r in cab['runs']:
        N, nt = r['n'], r['nt']; g = lambda t, k, w: (np.frombuffer(tr, t, k, p+w)); lon0, lat0, end, why, pt = g('<i4', N, 0), g('<i4', N, 4*N), g('<u2', N, 8*N), g('u1', N, 10*N), g('u1', N, 11*N); p += 12*N; X = []
        for o in (lon0, lat0):
            m = N*(nt-1); e = (g('u1', m, 0).astype('u2') | (g('u1', m, m).astype('u2') << 8)).astype('i2').reshape(N, nt-1).astype('i8'); p += 2*m; X.append(np.concatenate([o[:, None], o[:, None]+np.cumsum(np.cumsum(e, 1), 1)], 1)/1e4)
        T[r['id']] = (*X, end, why, pt)
    ver(p == len(tr) and list(T) == [r['id'] for r in s['runs'] if r['ok']], d, 'trayectorias completas:', len(T)); k = struct.unpack('<I', fi[:4])[0]; L = struct.unpack(f'<{k}I', fi[4:4+4*k]); q = 4+4*k; F = []
    for l in L: F.append(codec.decodificar(fi[q:q+l])); q += l
    ver(q == len(fi) and max(r['field'] for r in s['runs']) == k-1, 'campos:', k, [m['id'] for m, _ in F][:3], 'máx', round(max(float(np.nanmax(np.hypot(b['u'], b['v']))) for _, b in F), 2), 'm/s'); print('   avisos', s['warnings'], 'hasta', s['through'], s['versions'])
    for r in s['runs']:
        x, y, end, why, pt = T[r['id']]; mira = r['id'].startswith('opendrift'); otro = r['id'].replace('opendrift', 'parcels'); st = r['stats']; txt = f"{r['id']:34s} {r['start'][5:13]} neto {st['net']:6.1f} km  medio {st['mean']:.2f} máx {st['max']:.2f} m/s  dispersión {st['spread']:6.1f} km  vararon {st['stranded']} salieron {st['left']}"
        l = np.cumsum(np.array(r['lead'][0]).reshape(-1, 2), 0)/1e4; bien = np.allclose(l, np.c_[x[0], y[0]][:end[0]+1]) and st['max'] < 3.5
        if mira and otro in T:
            X, Y = T[otro][:2]; dd = R.distancia(x[:, -1], y[:, -1], X[:, -1], Y[:, -1]); txt += f'  | entre motores: mediana {np.median(dd):.1f} km'; bien &= bool(np.median(dd) < max(3, .12*st['path']))
        if mira or otro == r['id']: ver(bien, txt)
sys.exit(bool(mal))
