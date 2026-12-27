"""Lista de personas y correos, sin enviar nada: python pruebas/accesos.py"""
import email, email.policy, os, shutil, sys, tempfile, threading
R = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); W = tempfile.mkdtemp(prefix='accesos-'); mal = 0
os.environ.update(DRIFTSWA_PRIVADO=W+'/privado', DRIFTSWA_TRABAJO=W+'/estado', DRIFTSWA_BANDEJA=W+'/bandeja'); os.makedirs(W+'/privado'); sys.path.insert(0, R+'/pipeline')
import accesos as A
def ver(c, que, *x):
    global mal; mal += not c; print('  ok ' if c else ' MAL ', que, *x, flush=True)
dichos = []; A.decir = lambda *a: dichos.append(' '.join(map(str, a)))
def lista(t): open(W+'/privado/autorizados.txt', 'w', encoding='utf-8').write(t)
class Buzon:
    def __init__(s): s.hechos = []
    def pedir(s, metodo, ruta, intentos=1, json=None): s.hechos.append((ruta, json)); return {}
nadie = threading.Event(); pedido = lambda correo, i='1', job=None: dict(id=i, mail=A.huella(correo), job=job); correos = lambda: sorted(os.listdir(W+'/bandeja')) if os.path.isdir(W+'/bandeja') else []

ver(A.leer_lista() is None, 'sin archivo no hay lista'); lista('# nadie\n\n'); ver(A.leer_lista() is None, 'vacía cuenta como falla, no como «nadie»')
lista('\ufeff# grupo\n Ana@Ejemplo.org ; beto@ejemplo.org, ana@ejemplo.org\nceci@ejemplo.com.ar # nota\nesto no es\n'); l = A.leer_lista(); ver(l[0] == ['ana@ejemplo.org', 'beto@ejemplo.org', 'ceci@ejemplo.com.ar'], 'acepta comas, mayúsculas, repetidos y notas'); ver(set(l[1]) == {4}, 'señala el renglón que no se entiende')
b = Buzon(); a = A.Accesos(b, 'clave'); g = a.personas()['people']; ver(len(set(g)) == 3 and all(len(x) == 32 for x in g) and g == A.Accesos(b, 'clave').personas()['people'] and g != A.Accesos(b, 'otra').personas()['people'], 'seudónimos estables que dependen de la clave')
a.atender([pedido('nadie@ejemplo.org')], nadie); ver(b.hechos == [('access/1', {})] and not correos(), 'a quien no está en la lista no se le envía nada')
a.atender([pedido('ANA@ejemplo.org ', '2', 'abc'), pedido('ana@ejemplo.org', '3'), pedido('beto@ejemplo.org', '4')], nadie); ver(len(correos()) == 2, 'uno por persona aunque se pida dos veces seguidas'); ver(b.hechos[1][1]['who'] == g[0] and b.hechos[2] == ('access/3', {}), 'cada enlace queda asociado a su seudónimo')
m = email.message_from_bytes(open(W+'/bandeja/'+correos()[0], 'rb').read(), policy=email.policy.default); t = m.get_body(('plain',)).get_content(); h = m.get_body(('html',)).get_content(); ver(m['To'] == 'ana@ejemplo.org' and 'enlace' in m['Subject'] and 'link' in m['Subject'], 'asunto en los dos idiomas:', m['Subject']); ver('Hola:' in t and 'Hello,' in t and t.count('#d=') == 2 and h.count('#d=') == 3 and '&r=abc' in t and '{' not in t+h, 'texto en los dos idiomas con el enlace entero'); ver('beto' not in str(m), 'nadie ve el correo de otra persona')
import hashlib, re; c = re.search(r'#d=([a-z2-7]{26})&', t)[1]; ver(b.hechos[1][1]['hash'] == hashlib.sha256(c.encode()).hexdigest(), 'el buzón recibe solo la huella del código')
q = A.leer_json(a.memoria); q[g[0]] = [x-120*i for i, x in enumerate(q[g[0]]*6)][::-1]; q[g[0]] = [x-100 for x in q[g[0]]]; A.guardar_json(a.memoria, q); ver(not a.cupo(g[0]) and a.cupo(g[2]), 'seis por día por persona')
veces = []
def rota(para, enlace): veces.append(1); raise OSError(f'no se pudo con {para}')
A.enviar = rota; fin = threading.Event(); fin.wait = lambda s: False; q = A.leer_json(a.memoria); q.pop(g[1]); A.guardar_json(a.memoria, q); a.atender([pedido('beto@ejemplo.org', '5')], fin); ver(len(veces) == 3 and a.aviso()[0]['id'] == 'st-correo', 'si el correo falla se intenta tres veces y la web lo avisa'); A.enviar = lambda *x: None; q = A.leer_json(a.memoria); q.pop(g[1]); A.guardar_json(a.memoria, q); a.atender([pedido('beto@ejemplo.org', '6')], fin); ver(a.aviso() == [], 'y deja de avisar cuando vuelve a salir')
ver(not any('@' in x for x in dichos) and any('3 personas' in x for x in dichos), 'el registro no muestra ningún correo'); shutil.rmtree(W); print('MAL' if mal else 'todo bien'); sys.exit(bool(mal))
