"""Para quien administra: ver y borrar pedidos.   python pipeline/pedidos.py          lista
                                                python pipeline/pedidos.py ID [ID…]  borra (alcanza con el comienzo del ID)"""
import json, os, sys, urllib.error, urllib.request
c = json.load(open(os.path.expanduser('~/.config/driftswa/buzon.json')))
def pedir(ruta, metodo='GET'):
    with urllib.request.urlopen(urllib.request.Request(c['url']+'/v1/'+ruta, method=metodo, headers={'Authorization': 'Bearer '+c['secreto'], 'User-Agent': 'driftswa-calculo/1'}), timeout=60) as r: return json.loads(r.read().decode())
lista = pedir('jobs')['jobs']
if len(sys.argv) < 2:
    for j in lista: print(j['id'][:8], j['state'].ljust(8), j['created'], 'vence', j['expires'], '(cerrado)' if j['locked'] else '', j['name'])
    print(len(lista), 'pedidos')
for x in sys.argv[1:]:
    m = [j for j in lista if len(x) >= 5 and j['id'].startswith(x)]
    if len(m) != 1: print('no encontrado o ambiguo:', x); continue
    try: pedir('worker/jobs/'+m[0]['id'], 'DELETE'); print('borrado', x)
    except urllib.error.HTTPError as e: print('no se pudo borrar', x, '(ya no existe)' if e.code == 404 else e.code)
