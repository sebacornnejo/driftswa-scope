"""Empaqueta el resultado de un pedido. Formatos: docs/contrato.md; los lee web/src/lib/result.ts."""
import base64, gzip, json, os, struct
import numpy as np
from codec import codificar

Q = 10000

def enteros(lon, lat): return np.rint(np.stack([lon, lat])*Q).astype('i8')

def bloque(lon, lat, fin, por, punto):
    """lon, lat: [derivador, instante] en grados."""
    P = enteros(lon, lat); D = np.diff(P, axis=2)
    if np.abs(D).max(initial=0) > 32767: raise ValueError('salto imposible entre dos posiciones')
    E = np.diff(D, axis=2, prepend=0).astype('i8') & 0xffff; b = P[0, :, 0].astype('<i4').tobytes()+P[1, :, 0].astype('<i4').tobytes()+np.asarray(fin).astype('<u2').tobytes()+np.asarray(por).astype('u1').tobytes()+np.asarray(punto).astype('u1').tobytes()
    for e in E: b += (e & 255).astype('u1').tobytes()+(e >> 8).astype('u1').tobytes()
    return b

def trayectorias(runs):
    """runs: [(id, lon, lat, fin, por, punto)]"""
    cab = json.dumps(dict(v=1, q=Q, runs=[dict(id=r[0], nt=r[1].shape[1], n=r[1].shape[0]) for r in runs]), separators=(',', ':')).encode()
    return gzip.compress(struct.pack('<I', len(cab))+cab+b''.join(bloque(*r[1:]) for r in runs), 9, mtime=0)

def campos(lista):
    """lista: [(id, día, lat, lon, u, v)]"""
    b = [codificar(i, dia, lo, la, [('u', u, 'lin', None), ('v', v, 'lin', None)]) for i, dia, la, lo, u, v in lista]
    return gzip.compress(struct.pack(f'<I{len(b)}I', len(b), *map(len, b))+b''.join(b), 1, mtime=0)

def resumen(x): return gzip.compress(json.dumps(x, ensure_ascii=False, separators=(',', ':')).encode(), 9, mtime=0)

def distancia(x0, y0, x1, y1): return 6371*np.hypot(np.radians(x1-x0)*np.cos(np.radians((y0+y1)/2)), np.radians(y1-y0))

def dispersion(lon, lat):
    """km: radio cuadrático medio alrededor del centro del grupo, por instante."""
    cx, cy = lon.mean(0), lat.mean(0); return np.sqrt((distancia(cx, cy, lon, lat)**2).mean(0))

def cuentas(lon, lat, fin, por, punto, paso):
    d = distancia(lon[:, :-1], lat[:, :-1], lon[:, 1:], lat[:, 1:]); vale = np.arange(d.shape[1]) < fin[:, None]; v = d*1000/paso; grupos = [punto == g for g in np.unique(punto)]
    return dict(net=round(float(distancia(lon[:, 0], lat[:, 0], lon[:, -1], lat[:, -1]).mean()), 1), path=round(float(d.sum(1).mean()), 1), mean=round(float(v[vale].mean()) if vale.any() else 0, 3), max=round(float(v[vale].max(initial=0)), 3),
                spread=round(float(np.mean([dispersion(lon[g], lat[g])[-1] for g in grupos])), 1), stranded=int((por == 1).sum()), left=int((por == 2).sum()))

def guia(lon, lat, fin, por, punto):
    """El derivador que sale exactamente de cada punto, y la dispersión de su grupo."""
    P = enteros(lon, lat).transpose(1, 2, 0); lead, why, sp = [], [], []
    for g in range(int(punto.max())+1):
        k = np.flatnonzero(punto == g); i = k[0]; p = P[i, :fin[i]+1]; lead.append(np.diff(p, axis=0, prepend=np.zeros((1, 2), 'i8')).ravel().tolist()); why.append(int(por[i])); sp.append([round(float(x), 1) for x in dispersion(lon[k], lat[k])])
    return lead, why, sp

def cifrar(b, clave64, ident, parte):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    n = os.urandom(12); return n+AESGCM(base64.b64decode(clave64)).encrypt(n, b, f'{ident}/{parte}'.encode())
