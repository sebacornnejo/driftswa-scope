"""Corrientes para las simulaciones. Se corre por cron; no necesita a nadie.

    python datos.py              baja lo que falta, borra lo viejo y escribe almacen/estado.json
    python datos.py --bajar FUENTE AAAA-MM-DD CARPETA    (interno: un día, en un proceso aparte que se puede cortar)

Un archivo por día y fuente: enteros de 16 bits en mm/s, [variable, hora, lat, lon], -32768 = sin dato.
La altimetría no se baja: se lee la que ya mantiene dySWA Scope, y solo si falta se pide.
"""
import argparse, glob, io, json, logging, os, shutil, subprocess, sys, time, datetime as D
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from comun import *

DIAS = max(REGLAS['back'])//24          # hacia atrás en modo past
VACIO = -32768
FUENTES = {
    # vars: lo que se guarda, en orden; ventana: días respecto de hoy que tienen que estar; version: se reemplaza entera con cada pronóstico
    'globcurrent': dict(ds='cmems_obs-mob_glo_phy-cur_nrt_0.125deg_PT1H-i', vars=['ug', 'vg', 'ue0', 've0', 'ue15', 've15', 'ut', 'vt'], paso=3600, escala=1000, version=False),
    'glorys': dict(ds='cmems_mod_glo_phy-cur_anfc_0.083deg_PT6H-i', vars=['u0', 'v0', 'u15', 'v15', 'um', 'vm'], paso=21600, escala=1000, version=True),
    'superficie': dict(ds='cmems_mod_glo_phy_anfc_merged-uv_PT1H-i', vars=['ut', 'vt', 'us', 'vs'], paso=3600, escala=1000, version=True),
}
CAJA = dict(minimum_longitude=OESTE, maximum_longitude=ESTE, minimum_latitude=SUR, maximum_latitude=NORTE)
ATRAS = REGLAS['startBackHours']//24    # días de análisis previos que necesita el pronóstico

# ------------------------------------------------------------------ lectura

def carpeta(fuente):
    c = os.path.join(ALMACEN, fuente)
    if not FUENTES[fuente]['version']: return c
    v = leer_json(os.path.join(c, 'actual.json'))
    return os.path.join(c, v['v']) if v else None

def dias_de(fuente):
    c = carpeta(fuente); return sorted(f[:10] for f in os.listdir(c) if f.endswith('.npy')) if c and os.path.isdir(c) else []

def rango(fuente):
    """Primer y último instante guardados, sin huecos hasta el último. (None, None) si no hay nada."""
    if fuente == 'duacs': d = dias_duacs(); paso = 86400
    else: d = dias_de(fuente); paso = FUENTES[fuente]['paso']
    if not d: return None, None
    ini = len(d)-1
    while ini and (D.date.fromisoformat(d[ini])-D.date.fromisoformat(d[ini-1])).days == 1: ini -= 1
    a, b = (seg(D.datetime.fromisoformat(d[k])) for k in (ini, -1))
    if fuente != 'duacs':
        g = leer_json(os.path.join(carpeta(fuente), d[-1]+'.json')); b = g['t'][-1]
    return a, b

def serie(fuente, nombres, t0, t1):
    """(t[s], lat, lon, z[variable, t, lat, lon] en m/s) que cubre [t0, t1]. Error si falta algún día."""
    c = carpeta(fuente); k = [FUENTES[fuente]['vars'].index(n) for n in nombres]; T, Z, g = [], [], None
    d = fecha(t0).date()
    while d <= fecha(t1).date()+D.timedelta(days=1):
        f = os.path.join(c, f'{d}.npy')
        if os.path.exists(f):
            g = leer_json(f[:-4]+'.json'); T += g['t']; Z.append(np.load(f, mmap_mode='r')[k])
        d += D.timedelta(days=1)
    if not T: raise FaltanDatos(fuente)
    T = np.array(T); i0 = max(0, np.searchsorted(T, t0, 'right')-1); i1 = min(T.size, np.searchsorted(T, t1, 'left')+1)
    if T[0] > t0 or T[-1] < t1 or np.diff(T[i0:i1]).max(initial=0) > 6*3600: raise FaltanDatos(f'{fuente}: no cubre {iso(t0)} a {iso(t1)}')
    z = np.concatenate(Z, axis=1)[:, i0:i1]; return T[i0:i1], np.array(g['lat']), np.array(g['lon']), np.where(z == VACIO, np.nan, z/FUENTES[fuente]['escala']).astype('f4')

class FaltanDatos(Exception): pass

def mapa_duacs(dia):
    f = [x for x in glob.glob(f'{ALTI}/*_{dia.replace("-", "")}_*.nc') if os.path.basename(x).split('_')[-2] == dia.replace('-', '')]
    return sorted(f)[-1] if f else None

def dias_duacs():
    d = sorted({os.path.basename(x).split('_')[-2] for x in glob.glob(ALTI+'/*.nc')}); return [f'{x[:4]}-{x[4:6]}-{x[6:]}' for x in d]

def serie_duacs(t0, t1):
    """Geostrófica absoluta con la topografía media CNES-CLS18, igual que en dySWA Scope. Cada mapa vale a las 00 UTC."""
    sys.path.insert(0, os.path.join(BASE, 'SPASSO_SWA/src')); import MDT as M; from netCDF4 import Dataset
    d = fecha(t0).date(); fin = fecha(t1); T, Z = [], []
    while d <= fin.date()+(D.timedelta(days=1) if fin.hour else D.timedelta(0)):
        f = mapa_duacs(str(d))
        if not f: raise FaltanDatos(f'duacs {d}')
        with Dataset(f) as h:
            lon, lat = h['longitude'][:].data.astype('f8'), h['latitude'][:].data.astype('f8')
            i, j = np.flatnonzero((lon >= OESTE) & (lon <= ESTE)), np.flatnonzero((lat >= SUR) & (lat <= NORTE)); s = slice(j[0], j[-1]+1), slice(i[0], i[-1]+1)
            Z.append([M.read(h, n, MDT).filled(np.nan)[s].astype('f4') for n in ('ugos', 'vgos')])
        T.append(seg(D.datetime(d.year, d.month, d.day))); d += D.timedelta(days=1)
    return np.array(T), lat[j], lon[i], np.array(Z).transpose(1, 0, 2, 3)

# ----------------------------------------------------------------- descarga

def empacar(fuente, t, lat, lon, z, destino, dia):
    z = np.asarray(z, 'f4')*FUENTES[fuente]['escala']
    if np.isfinite(z).mean() < .2: raise ValueError(f'{fuente} {dia}: casi sin datos')
    q = np.where(np.isfinite(z), np.clip(np.round(z), -32767, 32767), VACIO).astype('i2'); b = io.BytesIO(); np.save(b, q)
    escribir(os.path.join(destino, f'{dia}.json'), json.dumps(dict(t=[int(x) for x in t], lat=[round(float(x), 6) for x in lat], lon=[round(float(x), 6) for x in lon], bajado=int(time.time()))).encode())
    escribir(os.path.join(destino, f'{dia}.npy'), b.getvalue())

def abrir(fuente, dia, variables, **k):
    import copernicusmarine as cm; logging.getLogger('copernicusmarine').setLevel('ERROR')
    ds = cm.open_dataset(dataset_id=FUENTES[fuente]['ds'], variables=variables, start_datetime=f'{dia}T00:00:00', end_datetime=f'{dia}T23:59:59', **CAJA, **k).load()
    if ds.sizes['time'] < 1: raise ValueError(f'{fuente} {dia}: sin tiempos')
    ds = ds.sortby('latitude'); return ds, (ds.time.values.astype('datetime64[s]').astype('i8')), ds.latitude.values, ds.longitude.values

def bajar(fuente, dia, destino):
    if fuente == 'globcurrent':
        ds, t, lat, lon = abrir(fuente, dia, ['uo', 'vo', 'ue', 've', 'utide', 'vtide']); z = {}
        en = lambda n, p: (ds[n].sel(depth=p, method='nearest') if 'depth' in ds[n].dims else ds[n]).values.reshape(t.size, lat.size, lon.size)
        # uo ya es geostrófica + Ekman + marea: se guardan por separado para poder prender y apagar cada una
        for c in 'uv': z[c+'g'] = en(c+'o', 0)-en(c+'e', 0)-en(c+'tide', 0); z[c+'e0'] = en(c+'e', 0); z[c+'e15'] = en(c+'e', 15); z[c+'t'] = en(c+'tide', 0)
    elif fuente == 'superficie':
        ds, t, lat, lon = abrir(fuente, dia, ['utide', 'vtide', 'vsdx', 'vsdy']); z = {a: ds[b].values.squeeze(1) for a, b in dict(ut='utide', vt='vtide', us='vsdx', vs='vsdy').items()}
    elif fuente == 'glorys':
        ds, t, lat, lon = abrir(fuente, dia, ['uo', 'vo'], minimum_depth=0, maximum_depth=16); ds = ds.sortby('depth'); p = ds.depth.values.astype('f8'); z = {}
        if abs(p[0]-.494) > .05 or abs(p[-1]-15.81) > .05 or p.size != 11: raise ValueError(f'niveles inesperados: {p}')
        # promedio 0-15,8 m: cada nivel pesa por el espesor que representa, porque los niveles no son equidistantes
        borde = np.r_[0, (p[1:]+p[:-1])/2, p[-1]]; w = np.diff(borde)[None, :, None, None]
        for c in 'uv':
            a = ds[c+'o'].transpose('time', 'depth', 'latitude', 'longitude').values; hay = np.isfinite(a)
            z[c+'0'] = a[:, 0]; z[c+'15'] = a[:, -1]
            with np.errstate(invalid='ignore'): z[c+'m'] = np.where(hay, a, 0).__mul__(w).sum(1)/np.where(hay.any(1), (hay*w).sum(1), np.nan)
    empacar(fuente, t, lat, lon, [z[n] for n in FUENTES[fuente]['vars']], destino, dia)

def ultimo_publicado(fuente):
    import copernicusmarine as cm; logging.getLogger('copernicusmarine').setLevel('ERROR')
    for p in cm.describe(dataset_id=FUENTES[fuente]['ds'], disable_progress_bar=True).products:
        for s in p.datasets[0].versions[0].parts[0].services:
            if s.service_name == 'arco-geo-series':
                for c in s.variables[0].coordinates:
                    if c.coordinate_id == 'time': return int(c.maximum_value/1000) if c.maximum_value else int(max(c.values)/1000)
    raise ValueError(f'{fuente}: el catálogo no dice hasta cuándo hay datos')

def aparte(*a, minutos):
    """En otro proceso, para poder cortarlo si la red se cuelga."""
    r = subprocess.run([PY['opendrift'], '-W', 'ignore', os.path.abspath(__file__), *map(str, a)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=minutos*60, text=True)
    if r.returncode: raise RuntimeError((r.stdout or '').strip()[-300:] or f'salida {r.returncode}')
    return r.stdout.strip()

def traer(fuente, dia, destino):
    for i in range(3):
        try: aparte('--bajar', fuente, dia, destino, minutos=10); return True
        except (RuntimeError, subprocess.TimeoutExpired) as e: decir(f'{fuente} {dia}: intento {i+1}:', str(e).replace('\n', ' ')[-220:]); time.sleep(10*(i+1))
    return False

def sano(f):
    try: return np.load(f, mmap_mode='r').ndim == 4 and bool(leer_json(f[:-4]+'.json'))
    except (OSError, ValueError, EOFError): return False

def poner_al_dia(fuente, ex):
    """Devuelve la lista de problemas."""
    F = FUENTES[fuente]; c = os.path.join(ALMACEN, fuente); os.makedirs(c, exist_ok=True); hoy = ahora().date()
    ult = int(aparte('--ultimo', fuente, minutos=4).split()[-1])
    if F['version']:
        act = leer_json(os.path.join(c, 'actual.json'), {}); edad = time.time()-act.get('bajado', 0)
        hace_falta = ult > act.get('ult', 0) or edad > 26*3600
        if not hace_falta: decir(fuente, 'sin novedades'); return []
        v = f'{ahora():%Y%m%d%H%M}'; d = os.path.join(c, v); os.makedirs(d, exist_ok=True)
        ok = all(list(ex.map(lambda k: traer(fuente, str(hoy+D.timedelta(days=k)), d), range(-ATRAS-1, (fecha(ult).date()-hoy).days+1))))
        if not ok: shutil.rmtree(d, ignore_errors=True); return ['download']
        guardar_json(os.path.join(c, 'actual.json'), dict(v=v, ult=ult, bajado=int(time.time())))
        for x in sorted(os.listdir(c)):         # la versión anterior queda un rato: puede haber un cálculo leyéndola
            p = os.path.join(c, x)
            if os.path.isdir(p) and x != v and time.time()-os.path.getmtime(p) > 2*3600: shutil.rmtree(p, ignore_errors=True)
        return []
    fin = fecha(ult).date(); quiero = [str(fin-D.timedelta(days=k)) for k in range(DIAS+2)]; faltan = []
    for d in quiero:
        f = os.path.join(c, d+'.npy'); g = leer_json(f[:-4]+'.json') if os.path.exists(f) else None
        if not g or not sano(f): faltan.append(d); continue
        # el día se completa y se reprocesa con más pasadas de satélite: se vuelve a bajar a los 3 y a los 6 días
        edad = (g['bajado']-seg(D.datetime.fromisoformat(d)))/86400; hoy_edad = (time.time()-seg(D.datetime.fromisoformat(d)))/86400
        if g['t'][-1] < min(ult, seg(D.datetime.fromisoformat(d))+82800) or any(edad < k <= hoy_edad for k in ((4, 7))): faltan.append(d)
    decir(fuente, 'hasta', iso(ult), '|', 'por bajar:', len(faltan)); malos = [d for d, ok in zip(faltan, ex.map(lambda d: traer(fuente, d, c), faltan)) if not ok]
    for f in os.listdir(c):
        if f[:10] < quiero[-1] or f.endswith('.tmp'): os.remove(os.path.join(c, f))
    return ['download'] if malos else []

def altimetria():
    """La mantiene dySWA Scope. Si está vieja o incompleta se piden los días que faltan con la misma herramienta."""
    d = dias_duacs(); hoy = ahora().date()
    if d and (hoy-D.date.fromisoformat(d[-1])).days <= 1 and rango('duacs')[0] <= seg(D.datetime.fromisoformat(d[-1]))-DIAS*86400: return []
    try: subprocess.run([PY['spasso'], '-W', 'ignore', os.path.join(BASE, 'tools/descargar_altimetria.py'), '--fecha', 'ultimo', '--dias', str(DIAS+2), '--dest', os.path.dirname(ALTI)], timeout=2400, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); return []
    except (subprocess.SubprocessError, OSError) as e: decir('altimetría:', repr(e)[:200]); return ['download']

NOMBRES = dict(duacs='Copernicus Marine · DUACS', globcurrent='Copernicus Marine · GLOBCURRENT', glorys='Copernicus Marine · GLORYS12', surface='Copernicus Marine · GLORYS12 (marea y oleaje)')
CLAVES = dict(globcurrent='globcurrent', glorys='glorys', superficie='surface', duacs='duacs')
def estado(fallas):
    """Lo que ve la web: qué hay de cada fuente y qué anda mal."""
    f, av = {}, []; h = time.time()
    for q, k in CLAVES.items():
        a, b = rango(q); limite = dict(duacs=60, globcurrent=60).get(q, -168)      # horas de atraso toleradas; en pronósticos, de horizonte mínimo
        if a is not None: f[k] = dict(first=iso(a), last=iso(b))
        if a is None or (h-b)/3600 > limite: av.append(dict(id='st-'+k, level='warn' if a else 'error', code='download' if fallas.get(q) else 'stale', source=NOMBRES[k], **({'last': iso(b)[:10]} if a else {})))
    x = dict(sources=f, notices=av, at=iso(h)); guardar_json(os.path.join(ALMACEN, 'estado.json'), x); return x

def main():
    p = argparse.ArgumentParser(); p.add_argument('--bajar', nargs=3); p.add_argument('--ultimo'); p.add_argument('--solo', nargs='*'); a = p.parse_args()
    if a.bajar: return bajar(*a.bajar)
    if a.ultimo: return print(ultimo_publicado(a.ultimo))
    fallas = {}
    with ThreadPoolExecutor(4) as ex, ThreadPoolExecutor(6) as fuera:
        def uno(q):
            try: return altimetria() if q == 'duacs' else poner_al_dia(q, ex)
            except Exception as e: decir(q, 'falló:', repr(e)[:300]); return ['download']
        qs = a.solo or ['duacs', *FUENTES]
        for q, r in zip(qs, fuera.map(uno, qs)): fallas[q] = r
    x = estado(fallas)
    for k, v in x['sources'].items(): decir(k, v['first'], v['last'])
    decir('avisos:', [n['id'] for n in x['notices']] or 'ninguno'); sys.exit(1 if any(fallas.values()) else 0)

if __name__ == '__main__': main()
