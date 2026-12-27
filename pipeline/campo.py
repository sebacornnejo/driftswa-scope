"""Corriente que siente cada cuerpo, ya combinada, sobre la grilla de su fuente. Fórmulas y respaldo: docs/boyas.md.

GLOBCURRENT: uo ya es geostrófica + Ekman + marea; aquí se guardan separadas y se suman solo las que pidió la persona.
GLORYS12: uo no trae marea ni oleaje; se agregan. La marea es barotrópica: vale para todos los niveles.
"""
import json, os, threading
import numpy as np
from netCDF4 import Dataset              # aquí y no en guardar(): dos hilos no deben cargarla a la vez
from comun import *
import datos

STOKES = dict(w0=1., carthe=.6)          # fracción de la deriva de Stokes de superficie; a 15 m es despreciable
NIVEL = dict(globcurrent=dict(w0='0', carthe='0', w15='15', svp='15'), glorys=dict(w0='0', carthe='0', w15='15', svp='15', wavg='m'))
PASO = 0.02                              # grados, mapa de detención
ESCRIBIR = threading.Lock()              # la biblioteca de NetCDF no admite dos hilos a la vez: sin esto el cálculo se caía al azar
BORDE = 0.1                              # grados: se detiene antes de salirse de la grilla; en un paso no llega a recorrer eso

def interpolar_t(t, z, tt):
    if t.size == tt.size and (t == tt).all(): return z
    i = np.clip(np.searchsorted(t, tt, 'right')-1, 0, t.size-2); w = np.clip((tt-t[i])/(t[i+1]-t[i]), 0, 1).astype('f4')[:, None, None]
    return z[i]*(1-w)+z[i+1]*w

def armar(fuente, cuerpo, p, t0, t1, avisos=None):
    """(t, lat, lon, u, v) que cubre [t0, t1]. Agrega a `avisos` lo que no se pudo incluir."""
    hora = lambda: np.arange(t0//3600*3600, -(-t1//3600)*3600+1, 3600)
    if fuente == 'duacs': t, la, lo, z = datos.serie_duacs(t0, t1); return t, la, lo, z[0], z[1]
    if fuente == 'globcurrent':
        n = ['ug', 'vg']; w = [1., 1.]
        if p['ekman']:
            for k, f in dict(w0=[('0', 1)], carthe=[('0', 1)], w15=[('15', 1)], svp=[('15', 1)], wavg=[('0', .5), ('15', .5)])[cuerpo]: n += ['ue'+k, 've'+k]; w += [f, f]
        if p['tide']: n += ['ut', 'vt']; w += [1., 1.]
        t, la, lo, z = datos.serie(fuente, n, t0, t1); return t, la, lo, sum(a*b for a, b in zip(z[0::2], w[0::2])), sum(a*b for a, b in zip(z[1::2], w[1::2]))
    k = NIVEL['glorys'][cuerpo]; t, la, lo, z = datos.serie('glorys', ['u'+k, 'v'+k], t0, t1); extra = []
    if p['tide']: extra.append((['ut', 'vt'], 1.))
    if p['stokes'] and cuerpo in STOKES: extra.append((['us', 'vs'], STOKES[cuerpo]))
    if not extra: return t, la, lo, z[0], z[1]
    tt = hora(); u, v = interpolar_t(t, z[0], tt), interpolar_t(t, z[1], tt)
    a, b = datos.rango('superficie')         # termina una hora antes que la corriente: esa hora repite el último valor
    if a is None or a > t0 or b < t1-3*3600:
        if avisos is not None: avisos.add('surface')
        return t, la, lo, z[0], z[1]
    for n, f in extra:
        ts, las, los, s = datos.serie('superficie', n, t0, min(t1, b))
        if not (np.allclose(las, la, atol=1e-3) and np.allclose(los, lo, atol=1e-3)): raise ValueError('grillas distintas')
        s = np.nan_to_num(s); u = u+f*interpolar_t(ts, s[0], tt); v = v+f*interpolar_t(ts, s[1], tt)
    return tt, la, lo, u, v

def extender(z, veces=3):
    """Lleva la corriente hasta la costa: cada celda vacía toma el promedio de sus vecinas con dato, hasta `veces` celdas."""
    for _ in range(veces):
        falta = np.isnan(z)
        if not falta.any(): break
        a = np.pad(z, [(0, 0), (1, 1), (1, 1)], constant_values=np.nan); hay = np.isfinite(a); a = np.where(hay, a, 0); s = np.zeros(z.shape, 'f4'); n = np.zeros(z.shape, 'u1')
        for i in (0, 1, 2):
            for j in (0, 1, 2):
                if (i, j) != (1, 1): c = (slice(None), slice(i, i+z.shape[1]), slice(j, j+z.shape[2])); s += a[c]; n += hay[c]
        z = np.where(falta & (n > 0), s/np.maximum(n, 1), z)
    return z

def tierra():
    """Máscara de tierra de 0,02° con la misma costa que dibuja la web. Se prepara una vez."""
    f = os.path.join(ALMACEN, 'tierra.npz')
    if not os.path.exists(f):
        import shapely, io; lon, lat = np.arange(OESTE, ESTE+PASO/2, PASO), np.arange(SUR, NORTE+PASO/2, PASO); m = np.zeros((lat.size, lon.size), bool); X, Y = np.meshgrid(lon, lat)
        anillo = lambda d: np.cumsum(np.array(d).reshape(-1, 2), 0)/1000
        for pol in json.load(open(os.path.join(RAIZ, 'web/public/geo/land.json'))):
            g = shapely.make_valid(shapely.Polygon(anillo(pol[0]), [anillo(h) for h in pol[1:]])); x0, y0, x1, y1 = g.bounds; shapely.prepare(g)
            s = slice(*np.searchsorted(lat, [y0, y1+PASO])), slice(*np.searchsorted(lon, [x0, x1+PASO]))
            if X[s].size: m[s] |= shapely.contains_xy(g, X[s], Y[s])
        b = io.BytesIO(); np.savez_compressed(b, lon=lon, lat=lat, m=m); escribir(f, b.getvalue())
    with np.load(f) as d: return d['lon'], d['lat'], d['m']

def detencion(la, lo, u):
    """0 agua con dato, 1 tierra, 2 sin dato o fuera de la grilla. En la grilla de `tierra`."""
    x, y, m = tierra(); i, j = np.rint((x-lo[0])/(lo[-1]-lo[0])*(lo.size-1)).astype(int), np.rint((y-la[0])/(la[-1]-la[0])*(la.size-1)).astype(int)
    vacio = np.isnan(u).any(0); s = np.where(vacio[np.clip(j, 0, la.size-1)][:, np.clip(i, 0, lo.size-1)], 2, 0).astype('u1')
    fuera = lambda c, a: (c < a[0]+BORDE) | (c > a[-1]-BORDE)
    s[fuera(y, la)] = 2; s[:, fuera(x, lo)] = 2; s[m] = 1; return s

def guardar(f, t, la, lo, u, v):
    """NetCDF simple que leen los dos motores."""
    with ESCRIBIR, Dataset(f, 'w', format='NETCDF3_64BIT_OFFSET') as d:
        for n, x, k in (('time', t, 'f8'), ('latitude', la, 'f8'), ('longitude', lo, 'f8')): d.createDimension(n, len(x)); d.createVariable(n, k, (n,))[:] = x
        d['time'].units = 'seconds since 1970-01-01 00:00:00'; d['time'].calendar = 'standard'; d['time'].axis = 'T'; d['time'].standard_name = 'time'
        for n, a in (('latitude', 'Y'), ('longitude', 'X')): d[n].standard_name = n; d[n].units = 'degrees_north' if a == 'Y' else 'degrees_east'; d[n].axis = a
        for n, z, s in (('uo', u, 'eastward'), ('vo', v, 'northward')): h = d.createVariable(n, 'f4', ('time', 'latitude', 'longitude')); h.standard_name = f'{s}_sea_water_velocity'; h.units = 'm s-1'; h[:] = np.nan_to_num(z)

def medio(t, la, lo, u, v, a, b):
    """Corriente media entre a y b, en celdas de unos 0,25°, para dibujar de fondo."""
    k = (t >= a) & (t <= b); k = k if k.any() else np.abs(t-(a+b)/2) == np.abs(t-(a+b)/2).min(); r = max(1, int(round(.25/(lo[1]-lo[0]))))
    ny, nx = la.size//r, lo.size//r; sal = []
    for z in (u, v):
        m = z[k].mean(0)[:ny*r, :nx*r].reshape(ny, r, nx, r).transpose(0, 2, 1, 3).reshape(ny, nx, -1); n = np.isfinite(m).sum(-1)
        sal.append(np.where(n*2 >= r*r, np.nansum(m, -1)/np.maximum(n, 1), np.nan))
    return la[:ny*r].reshape(ny, r).mean(1), lo[:nx*r].reshape(nx, r).mean(1), *sal
