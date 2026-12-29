"""Recorrido de la web compilada con un navegador, el buzón local y el cálculo real.
   python web/tests/recorrido.py --capturas DIR [--partes pedir,sentido,cerrado,fallas,medidas] [--url URL]
Compila en una carpeta temporal, levanta todo en 127.0.0.1 y lo apaga al final. Con --url y --api prueba la web publicada. DATOS = carpeta data de dySWA Scope para el fondo."""
import argparse, csv, email, email.policy, glob, http.server, io, json, os, shutil, subprocess, sys, tempfile, threading, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
W = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); R = os.path.dirname(W); NODE = os.path.expanduser('~/miniconda3/envs/openclaw/bin'); PY = os.path.expanduser('~/miniconda3/envs/opendrift/bin/python')
PUERTO, API = 5198, 5194; a = argparse.ArgumentParser(); a.add_argument('--capturas', default=''); a.add_argument('--partes', default='pedir,sentido,cerrado,fallas,medidas'); a.add_argument('--url', default=''); a.add_argument('--api', default=f'http://127.0.0.1:{API}', help='con --url: el buzón de esa web'); a.add_argument('--interno', default=''); o = a.parse_args()
TAM = dict(escritorio=(1366, 800, False), puente=(1024, 600, False), telefono=(390, 844, True), chico=(360, 640, True)); 
BANDEJA = os.environ.get('DRIFTSWA_BANDEJA', ''); MARCA = os.urandom(2).hex(); DATOS = os.environ.get('DATOS', ''); bien = mal = 0
pedido = lambda ruta: urllib.request.Request(o.api+ruta, headers={'User-Agent': 'driftswa-prueba/1'})
def ver(c, que, *x):
    global bien, mal; bien += bool(c); mal += not c; print(('  ok ' if c else ' MAL ')+que, *x, flush=True)

MEDIR = r'''()=>{const o=[];const v=e=>{const r=e.getBoundingClientRect(),c=getComputedStyle(e);return r.width>0&&r.height>0&&c.visibility!='hidden'};
 if(document.documentElement.scrollWidth>innerWidth)o.push('la página desborda');
 for(const p of document.querySelectorAll('.pbody,.pfoot,#bridge,#foot,#tabs'))if(v(p)&&p.scrollWidth>p.clientWidth+1)o.push('desborda '+(p.id||p.className));
 const T=[...document.querySelectorAll('#ticks span.named')].filter(v).map(e=>{const g=document.createRange();g.selectNodeContents(e);return g.getBoundingClientRect()}).sort((a,b)=>a.left-b.left);for(let i=1;i<T.length;i++)if(T[i].left<T[i-1].right-1)o.push('se pisan dos fechas');
 for(const e of document.querySelectorAll('button,input,select,summary')){if(!v(e)||e.closest('.maplibregl-control-container'))continue;const r=(e.closest('label')||e).getBoundingClientRect();
  if((r.height<43.5||r.width<43.5)&&!e.matches('.link,button.unit,.map-point'))o.push('botón chico '+(e.dataset.k||e.className)+' '+Math.round(r.width)+'x'+Math.round(r.height));
  const n=e.getAttribute('aria-label')||e.innerText||(e.labels&&e.labels[0]&&e.labels[0].innerText)||e.getAttribute('aria-labelledby')||e.title;if(!n||!n.trim())o.push('sin nombre '+(e.dataset.k||e.id||e.className))}
 const L=c=>{const m=c.match(/[\d.]+/g).map(Number),f=x=>{x/=255;return x<=.03928?x/12.92:((x+.055)/1.055)**2.4};return [.2126*f(m[0])+.7152*f(m[1])+.0722*f(m[2]),m[3]===undefined?1:m[3]]};
 const w=document.createTreeWalker(document.body,4);while(w.nextNode()){const n=w.currentNode,e=n.parentElement;if(!n.textContent.trim()||!v(e)||e.closest('#map,.sr,noscript,script,:disabled,[inert]'))continue;let b=e,g;while(b){const c=getComputedStyle(b).backgroundColor;if(L(c)[1]>.5){g=c;break}b=b.parentElement}
  const x=L(getComputedStyle(e).color)[0],y=g?L(g)[0]:0,k=(Math.max(x,y)+.05)/(Math.min(x,y)+.05);if(k<4.5)o.push('contraste '+k.toFixed(1)+' «'+n.textContent.trim().slice(0,20)+'»')}
 return [...new Set(o)]}'''

class Pagina:
    def __init__(s, nav, tam, idioma='es-AR', nuevo=False, **k):
        w, h, t = TAM[tam]; s.tam = tam; s.tactil = t; s.c = nav.new_context(viewport=dict(width=w, height=h), locale=idioma, timezone_id='America/Argentina/Buenos_Aires', accept_downloads=True, **(dict(is_mobile=True, has_touch=True) if t else {}), **k); s.c.set_default_timeout(15000)
        if not nuevo: s.c.add_init_script("localStorage.getItem('driftswa-prefs')||localStorage.setItem('driftswa-prefs',JSON.stringify({welcomed:true}))")
        s.p = s.c.new_page(); s.errores = []; s.p.on('pageerror', lambda e: s.errores.append(str(e))); s.p.on('console', lambda m: s.errores.append(m.text) if m.type == 'error' else None)
    def ir(s, h='', t=2500): s.p.goto(o.url+h); s.p.wait_for_timeout(t); return s
    def k(s, clave, t=250): s.p.click(f'[data-k="{clave}"]'); s.p.wait_for_timeout(t); return s
    def paso(s, t): return s if s.p.query_selector(f'[data-k="step-{t}"][aria-expanded="true"]') else s.k('step-'+t)
    def foto(s, n):
        if o.capturas: s.p.screenshot(path=f'{o.capturas}/{n}_{s.tam}.png')
    def hasta(s, f, seg, que):
        t = time.time()
        while time.time()-t < seg:
            if s.p.evaluate(f): ver(True, que, f'({time.time()-t:.0f} s)'); return True
            s.p.wait_for_timeout(400)
        ver(False, que, 'no pasó en', seg, 's'); s.foto('falla'); return False
    lista = lambda s, nombre, que: s.hasta("()=>[...document.querySelectorAll('.job.ready')].some(e=>e.innerText.includes('%s'))" % nombre, 120, que)
    cuerpo = lambda s: s.p.inner_text('#dock .pbody')

def pedir(nav):
    s = Pagina(nav, 'escritorio', permissions=['clipboard-read', 'clipboard-write']).ir(); p = s.p; s.foto('1_inicio'); s.paso('when'); s.k('mode-forecast'); s.foto('2_cuando'); s.paso('where'); p.mouse.click(1000, 330); p.wait_for_timeout(300); p.fill('[data-k="pt-text"]', '38 30 S 56 12 W'); s.k('pt-add', 700); ver(p.locator('.ptgo').count() == 2, 'dos puntos: uno en el mapa, otro escrito'); s.foto('3_donde')
    s.paso('what'); s.foto('4_que'); s.paso('model'); s.k('model-both'); s.paso('send'); p.fill('[data-k="name"]', f'Lance <b>de</b> prueba {MARCA}'); s.foto('5_enviar'); s.k('submit', 1500); s.foto('6_enviado'); ver('Lance <b>de</b> prueba' in s.cuerpo(), 'el nombre se muestra como texto, no como código')
    if not s.lista(MARCA, 'el pedido queda listo'): return
    p.click('.job.ready:has-text("%s") [data-k^="view-"]' % MARCA); p.wait_for_timeout(3500); s.foto('7_resultado'); ver('OpenDrift' in s.cuerpo() and 'Parcels' in s.cuerpo(), 'se ven las simulaciones de los dos modelos'); ver('#r=' in p.url, 'el enlace del resultado queda en la dirección')
    if not habilitar(nav, s): return
    for k, f in (('csv', lambda b: len(list(csv.reader(l for l in io.StringIO(b.decode()) if not l.startswith('#')))) > 100), ('nc', lambda b: b[:3] == b'CDF' or b[:2] == b'PK')):
        with p.expect_download(timeout=30000) as e: s.k('dl-'+k)
        b = open(e.value.path(), 'rb').read(); ver(f(b) and '_forward_' in e.value.suggested_filename, 'descarga', e.value.suggested_filename, len(b)//1024, 'KB')
    q = p.query_selector('[data-k="get-tracks"]'); q and q.click(); p.wait_for_timeout(2500); s.foto('8_todos'); x0 = p.inner_text('#when'); p.click('#playbox button'); p.wait_for_timeout(2500); x1 = p.inner_text('#when'); s.foto('9_animado'); ver(x0 != x1, 'la animación avanza:', x1); p.click('#playbox button'); p.wait_for_timeout(300); x2 = p.inner_text('#when'); p.click('#nextbox button'); p.wait_for_timeout(300); ver(p.inner_text('#when') != x2, 'paso a paso'); ver(not p.evaluate(MEDIR), 'medidas del resultado', p.evaluate(MEDIR))
    for by in ('speed', 'age'): s.k('by-'+by, 500); s.foto('10_'+by)
    otro = Pagina(nav, 'telefono', 'en-GB').ir(p.url[p.url.index('#'):], 4000); otro.foto('11_compartido'); ver('Parcels' in otro.p.inner_text('body'), 'otra persona lo abre con el enlace, en inglés'); ver(not s.errores and not otro.errores, 'sin errores en la consola', (s.errores+otro.errores)[:3])
    s.k('tab-jobs', 600); ident = p.get_attribute('.job.ready:has-text("%s")' % MARCA, 'data-k'); s.k('rm-'+ident, 400); s.k('rm-yes-'+ident, 1500); ver(ident not in p.content(), 'el pedido de prueba se borra')

def sentido(nav):
    """El sentido se lee en la lista, en el resultado y en la leyenda del mapa, en los dos idiomas."""
    s = Pagina(nav, 'escritorio').ir(); p = s.p; s.paso('where'); p.fill('[data-k="pt-text"]', '45 30 S 60 12 W'); s.k('pt-add', 700)
    for i, (clave, es, en) in enumerate((('sense--1', 'hacia atrás', 'backward'), ('sense-1', 'hacia adelante', 'forward'))):
        i and s.k('tab-sim', 500); s.paso('when'); s.k(clave)
        if i: s.k('back-24'); s.k('back-48'); s.paso('what'); s.k('body-w15'); s.k('body-carthe')      # más simulaciones que colores: otra leyenda
        s.paso('send'); n = f'Sentido {i} {MARCA}'; p.fill('[data-k="name"]', n); s.k('submit', 1500)
        if not s.lista(n, 'listo el pedido '+es): return
        f = p.inner_text('.job.ready:has-text("%s")' % n); ver(es in f, 'la lista dice', es, '|', f.split('\n')[2][:110]); s.foto(f'{i}_lista'); p.click('.job.ready:has-text("%s") [data-k^="view-"]' % n); p.wait_for_timeout(3000); s.foto(f'{i}_resultado')
        c = s.cuerpo().lower(); ver(c.count(es) >= 2 and en in c, 'el resultado dice', es, 'y', en); s.k('by-speed', 500); ver(es in p.inner_text('#legend').lower(), 'la leyenda del mapa también:', p.inner_text('#legend').split('\n')[0]); ver(p.evaluate("()=>{const e=document.querySelector('#legend .lname');return e.scrollWidth<=e.clientWidth}"), 'y entra completo'); i and (s.k('by-run', 600), s.foto('varias'), ver(p.locator('#legend .keys li').first.inner_text() == es and p.evaluate("()=>{const a=document.querySelector('#legend .keys'),e=document.querySelector('#legend .lname');return a.scrollHeight<=a.clientHeight+1&&e.scrollWidth<=e.clientWidth}"), 'con muchas simulaciones abre la lista de colores:', p.inner_text('#legend').replace('\n', ' | '))); ver(not p.evaluate(MEDIR), 'medidas', p.evaluate(MEDIR))
        p.locator('#dock h3', has_text='Cómo se calculó').scroll_into_view_if_needed(); p.wait_for_timeout(200); s.foto(f'{i}_detalle')
        t = Pagina(nav, 'telefono', 'en-GB').ir(p.url[p.url.index('#'):], 4000); t.foto(f'{i}_ingles'); ver(en in t.p.inner_text('body').lower(), 'en el teléfono, en inglés:', en); ver(not t.p.evaluate(MEDIR), 'medidas del teléfono', t.p.evaluate(MEDIR)); t.c.close()
    s.k('tab-jobs', 600)
    for ident in [e.get_attribute('data-k') for e in p.query_selector_all('.job:has-text("%s")' % MARCA)]: s.k('rm-'+ident, 400); s.k('rm-yes-'+ident, 1500); ver(ident not in p.content(), 'se borra el pedido de prueba')
    ver(not s.errores, 'sin errores en la consola', s.errores[:3])

def habilitar(nav, s):
    """Descargas autorizadas: sin permiso no hay botones; el enlace del correo habilita el equipo donde se abre."""
    p = s.p; ver(not p.locator('[data-k="dl-csv"]').count() and p.locator('[data-k="mail"]').count() == 1, 'sin permiso se ve el correo y no los botones'); caja = p.locator('[data-k="mail"]'); caja.scroll_into_view_if_needed(); s.foto('7a_pide_correo'); ver(not p.evaluate(MEDIR), 'medidas con el correo', p.evaluate(MEDIR))
    if not BANDEJA: return False
    envio = []; p.on('request', lambda r: envio.append(r.post_data or '') if r.method == 'POST' and '/access' in r.url else None); caja.fill('mal'); s.k('mail-send', 400); ver(p.locator('#mail-bad').count() == 1 and not envio, 'un correo incompleto no se envía'); textos = []
    for quien in ('intruso@ejemplo.org', 'persona@ejemplo.org'): p.fill('[data-k="mail"]', quien); s.k('mail-send', 900); p.locator('.sent').scroll_into_view_if_needed(); textos.append(p.inner_text('.sent').replace(quien, '')); quien[0] == 'i' and s.k('mail-again')
    s.foto('7b_enviado'); ver(len(set(textos)) == 1 and 'SOPHyA' in textos[0], 'el mensaje es el mismo esté o no autorizado'); ver(len(envio) == 2 and not any('ejemplo' in x for x in envio), 'el correo no sale del navegador'); t = time.time()
    while not (cs := glob.glob(BANDEJA+'/*.eml')) and time.time()-t < 40: p.wait_for_timeout(500)
    ver(len(cs) == 1, 'llega un solo correo', f'({time.time()-t:.0f} s)')
    if not cs: return False
    texto = email.message_from_bytes(open(cs[0], 'rb').read(), policy=email.policy.default).get_body(('plain',)).get_content(); h = next(l for l in texto.split() if '#d=' in l); h = h[h.index('#'):]
    q = s.c.new_page(); q.goto(o.url+h); q.wait_for_timeout(3500); ver('d=' not in q.url and '#r=' in q.url, 'el código desaparece de la dirección y se abre el pedido'); ver('ya puede descargar' in q.inner_text('#floating'), 'avisa que quedó habilitado'); q.screenshot(path=f'{o.capturas}/7c_habilitado.png') if o.capturas else None; q.close(); p.wait_for_timeout(300); ver(p.locator('[data-k="dl-csv"]').count() == 1, 'la pestaña que ya estaba abierta también queda habilitada')
    t = Pagina(nav, 'telefono', 'en-GB').ir(h, 4000); t.foto('7d_telefono'); ver(t.p.locator('[data-k="dl-csv"]').count() == 1, 'el mismo enlace habilita el teléfono'); t.c.route('**/v1/access/**', lambda r: r.abort()); t.p.reload(); t.p.wait_for_timeout(3000); ver(t.p.locator('[data-k="dl-csv"]').count() == 1, 'sin conexión con el control, sigue habilitado')
    u = Pagina(nav, 'chico').ir('#d='+'a'*26, 2500); u.foto('7e_vencido'); ver('venció' in u.p.inner_text('#floating') and 'd=' not in u.p.url, 'un enlace vencido lo dice'); s.errores[:] = [e for e in s.errores if '404' not in e]; return True

def cerrado(nav):
    s = Pagina(nav, 'telefono', 'es-AR').ir(); p = s.p; s.k('tab-sim'); s.paso('where'); s.k('placing'); p.touchscreen.tap(230, 330); p.wait_for_timeout(400); s.foto('1_marcar'); s.k('p-done'); s.paso('send'); p.fill('[data-k="name"]', f'Cerrado de prueba {MARCA}'); s.k('access-locked'); p.fill('[data-k="pass"]', 'ñandú 2027 mar'); s.foto('2_contraseña'); envio = []
    p.on('request', lambda r: envio.append(r.post_data or '') if r.method == 'POST' else None); s.k('submit', 2500); ver(envio and 'ñandú' not in envio[0] and '\\u00f1and' not in envio[0] and '"lock"' in envio[0], 'la contraseña no sale del navegador')
    if not s.lista(MARCA, 'el pedido cerrado queda listo'): return
    s.foto('3_lista'); ident = p.get_attribute('.job.ready:has-text("%s")' % MARCA, 'data-k'); ver(json.loads(urllib.request.urlopen(pedido(f'/v1/jobs/{ident}')).read()).get('brief') is None, 'la ficha pública no muestra los puntos')
    t = Pagina(nav, 'puente').ir('#r='+ident, 2500); t.foto('4_pide'); t.p.fill('[data-k="unlock-pass"]', 'cualquiera'); t.k('unlock', 2500); ver(t.p.locator('#wrong').count() == 1, 'con otra contraseña no abre'); t.p.fill('[data-k="unlock-pass"]', 'ñandú 2027 mar'); t.k('unlock', 4500); t.foto('5_abierto'); ver(t.p.locator('[data-k="mail"]').count() == 1, 'con la correcta abre'); ver(not s.errores and not t.errores, 'sin errores en la consola', (s.errores+t.errores)[:3])
    s.k('rm-'+ident, 400); s.p.click(f'[data-k="rm-yes-{ident}"]'); s.p.wait_for_timeout(1500); ver(ident not in s.p.content(), 'quien lo pidió lo puede borrar')

def fallas(nav):
    s = Pagina(nav, 'telefono'); s.c.route('**/v1/**', lambda r: r.abort()); s.ir('', 6000); s.k('tab-jobs', 600); s.foto('1_sin_buzon'); ver(not any('PAGE' in e for e in s.errores) and s.cuerpo().strip(), 'sin buzón la web avisa y sigue:', s.cuerpo()[:90].replace('\n', ' '))
    base = json.loads(urllib.request.urlopen(pedido('/v1/status')).read()); base['seen'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(time.time()-7200)); s = Pagina(nav, 'puente'); s.c.route('**/v1/status', lambda r: r.fulfill(json=base, headers={'access-control-allow-origin': '*'})); s.ir(); s.foto('2_callado'); ver('disponible' not in s.p.inner_text('#bridge').replace('no disponible', ''), 'si el servidor calla se nota:', s.p.inner_text('#bridge').replace('\n', ' ')[:110])
    s = Pagina(nav, 'escritorio'); s.c.add_init_script("const g=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(t,...a){return /webgl/.test(t)?null:g.call(this,t,...a)}"); s.ir('', 3000); s.foto('3_sin_webgl'); ver(s.p.is_visible('#tabs'), 'sin WebGL la página se abre igual')

def medidas(nav):
    peso = []; s = Pagina(nav, 'chico', nuevo=True); s.p.on('requestfinished', lambda r: peso.append((r.sizes()['responseBodySize'], r.url))); s.ir('', 3500); s.foto('bienvenida'); print('   primera visita sin comprimir', sum(x for x, _ in peso)//1024, 'KB en', len(peso), 'pedidos')
    ajenas = {u.split('/')[2] for _, u in peso if u.startswith('http')}; ver(ajenas <= {x.split('/')[2] for x in (o.url, o.api)}, 'no llama a terceros', ajenas)
    for tam in TAM:
        for idioma in ('es-AR', 'en-GB'):
            s = Pagina(nav, tam, idioma).ir('', 1800); m = {}
            for t in ('sim', 'jobs', 'result', 'notices' if s.tactil else 'boat'):
                if not s.p.query_selector(f'[data-k="tab-{t}"][aria-expanded="true"]'): s.k('tab-'+t)
                m[t] = s.p.evaluate(MEDIR)
            s.k('tab-sim')
            for t in ('when', 'where', 'what', 'currents', 'model', 'send'):
                s.paso(t); m[t] = s.p.evaluate(MEDIR)
            x = {k: v for k, v in m.items() if v}; ver(not x and not s.errores, 'medidas', tam, idioma, x or '', s.errores[:2]); s.c.close()

def servir(raiz):
    class H(http.server.SimpleHTTPRequestHandler):
        def translate_path(s, p):
            p = p.split('?')[0].split('#')[0]
            for pre, r in (('/driftswa-scope/', raiz), ('/dyswa-scope/data/', DATOS)):
                if p.startswith(pre) and r: return os.path.join(r, os.path.normpath('/'+p[len(pre):]).lstrip('/') or 'index.html')
            return '/no-existe'
        def log_message(s, *_): pass
    h = http.server.ThreadingHTTPServer(('127.0.0.1', PUERTO), H); threading.Thread(target=h.serve_forever, daemon=True).start()

if o.interno:                                   # una parte, en su propio proceso
    from playwright.sync_api import sync_playwright
    o.capturas = o.capturas and os.path.join(o.capturas, o.interno); o.capturas and os.makedirs(o.capturas, exist_ok=True)
    with sync_playwright() as pw:
        nav = pw.chromium.launch(args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
        try: globals()[o.interno](nav)
        except Exception as e: ver(False, o.interno, repr(e)[:600])
        nav.close()
    print(f'{bien} bien, {mal} mal'); sys.exit(bool(mal))
tmp = tempfile.mkdtemp(prefix='recorrido-'); procs = []; env = dict(os.environ, PATH=NODE+':'+os.environ['PATH'], DRIFTSWA_BUZON=f'http://127.0.0.1:{API}', DRIFTSWA_SECRETO='local', DRIFTSWA_TRABAJO=tmp+'/estado', DRIFTSWA_ALMACEN=os.path.join(R, 'almacen'), ARCHIVO=tmp+'/buzon.sqlite', VITE_API=f'http://127.0.0.1:{API}', DRIFTSWA_PRIVADO=tmp+'/privado', DRIFTSWA_BANDEJA=tmp+'/bandeja'); os.makedirs(tmp+'/privado'); open(tmp+'/privado/autorizados.txt', 'w').write('persona@ejemplo.org\n')
try:
    ajena = bool(o.url)                         # en la web publicada no se piden enlaces: saldrían correos de verdad
    if not o.url:
        b = subprocess.run([NODE+'/npx', 'vite', 'build', '--outDir', tmp+'/dist', '--logLevel', 'error'], cwd=W, env=env, capture_output=True, text=True); assert b.returncode == 0, b.stderr
        servir(tmp+'/dist'); o.url = f'http://127.0.0.1:{PUERTO}/driftswa-scope/'; log = open(tmp+'/log', 'w'); procs = [subprocess.Popen([NODE+'/node', R+'/buzon/local.mjs', str(API)], env=env, stdout=log, stderr=log)]; time.sleep(1.5); procs.append(subprocess.Popen([PY, '-W', 'ignore', R+'/pipeline/atender.py'], env=env, stdout=log, stderr=log)); time.sleep(2)
    lanzar = lambda x: subprocess.run([sys.executable, os.path.abspath(__file__), '--interno', x, '--url', o.url, '--api', o.api, '--capturas', o.capturas], env=dict(os.environ, DRIFTSWA_BANDEJA='' if ajena else tmp+'/bandeja'), capture_output=True, text=True, timeout=280)
    partes = o.partes.split(',')
    with ThreadPoolExecutor(4) as ex:
        for x, r in zip(partes, ex.map(lanzar, partes)): print('==', x); print(r.stdout.rstrip(), r.stderr[-800:]); mal += bool(r.returncode)
finally:
    for x in reversed(procs): x.terminate(); x.wait(20)
    shutil.rmtree(tmp, ignore_errors=True)
print('MAL' if mal else 'TODO BIEN'); sys.exit(bool(mal))
