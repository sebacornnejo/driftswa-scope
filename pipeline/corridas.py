"""Validación de un pedido y su despliegue en simulaciones. Mismas reglas que web/src/lib/{validate,runs}.ts (ver docs/contrato.md)."""
from comun import REGLAS as R, leer_iso

class Invalido(Exception): pass

def corridas(p):
    horas = sorted(p['back']) if p['mode'] == 'past' else [p['hours']]
    return [dict(id=f'{m}.{f}.{c}.{h}', model=m, source=f, body=c, hours=h) for m in R['models'] if m in p['models'] for h in horas
            for f in R['modes'][p['mode']] if f in p['sources'] for c in R['bodies'] if c in p['bodies'] and R['compat'][f][c] != 'no']

def paso_salida(horas): return next(s for tope, s in R['sampling'] if horas <= tope)

def validar(p):
    """El buzón ya validó; esto protege al cálculo si algo cambia."""
    def exigir(c, que):
        if not c: raise Invalido(que)
    num = lambda x: isinstance(x, (int, float)) and not isinstance(x, bool) and x == x and abs(x) < 1e6
    unicos = lambda l, de: isinstance(l, list) and l and len(set(l)) == len(l) and set(l) <= set(de)
    exigir(p.get('v') == 1 and p.get('mode') in R['modes'], 'modo'); L = R['limits']; o, s, e, n = R['region']
    pts = p['points']; exigir(isinstance(pts, list) and 1 <= len(pts) <= L['points'], 'puntos')
    for q in pts: exigir(num(q['lon']) and num(q['lat']) and o <= q['lon'] <= e and s <= q['lat'] <= n and type(q['n']) is int and 1 <= q['n'] <= L['perPoint'], 'punto')
    for k, tope in (('radius', R['radius']['max']), ('diffusion', R['diffusion']['max']), ('noise', R['noise']['max'])): exigir(num(p[k]) and 0 <= p[k] <= tope, k)
    if p['mode'] == 'past': exigir(unicos(p['back'], R['back']) and p['sense'] in (1, -1) and p['start'] is None and p['hours'] == 0, 'plazo')
    else: exigir(p['back'] == [] and p['sense'] == 1 and p['hours'] in R['hours'] and leer_iso(p['start']) % 3600 == 0, 'plazo')
    exigir(unicos(p['sources'], R['modes'][p['mode']]) and unicos(p['bodies'], R['bodies']) and unicos(p['models'], R['models']), 'opciones')
    exigir(all(isinstance(p[k], bool) for k in ('ekman', 'tide', 'stokes')), 'componentes')
    c = corridas(p); t = sum(q['n'] for q in pts); exigir(1 <= len(c) <= L['runs'] and t <= L['perRun'] and t*len(c) <= L['tracks'], 'tamaño'); return c
