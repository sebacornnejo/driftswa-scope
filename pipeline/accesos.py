"""Descargas autorizadas: a quien está en la lista le llega por correo un enlace que habilita su equipo.

Dos archivos privados en ~/.config/driftswa/, que nunca salen del servidor:
  autorizados.txt   un correo por línea; lo que sigue a # es comentario. Los cambios se aplican solos en un minuto.
  correo.env        EMAIL_FROM y GMAIL_APP_PW (contraseña de aplicación) de la cuenta que envía.
La web manda solo la huella del correo: el buzón no conoce ninguna dirección. Al registro tampoco va ninguna.

python pipeline/accesos.py   revisa los dos archivos sin mostrarlos ni enviar nada"""
import base64, email.policy, hashlib, hmac, os, re, smtplib, ssl, sys, time, unicodedata
from email.message import EmailMessage
from comun import *

PRIVADO = os.environ.get('DRIFTSWA_PRIVADO') or os.path.expanduser('~/.config/driftswa')
BANDEJA = os.environ.get('DRIFTSWA_BANDEJA')                       # pruebas: los correos quedan en esta carpeta y no se envían
WEB = os.environ.get('DRIFTSWA_WEB') or 'https://sebacornnejo.github.io/driftswa-scope/'
SERVIDOR = ('smtp.gmail.com', 465)
ENTRE, POR_DIA = 60, 6                                              # por persona: segundos entre correos y correos por día
DIAS, EQUIPOS = 3, 5                                                # lo que dice el correo; lo hace cumplir el buzón
CORREO = re.compile(r'[^\s@<>,;"]+@[^\s@<>,;"]+\.[a-z]{2,}')

limpio = lambda s: unicodedata.normalize('NFKC', s).strip().lower()
huella = lambda correo: hashlib.sha256(f'driftswa-descargas|{limpio(correo)}'.encode()).hexdigest()

def leer_lista():
    """(correos, renglones que no se entienden), o None si no se pudo leer o está vacía: una falla no deja a nadie afuera."""
    try:
        with open(os.path.join(PRIVADO, 'autorizados.txt'), encoding='utf-8-sig') as h: renglones = h.read().splitlines()
    except (OSError, UnicodeDecodeError): return None
    bien, mal = [], []
    for n, r in enumerate(renglones, 1):
        for x in re.split(r'[\s,;]+', r.split('#')[0]):
            if x: bien.append(limpio(x)) if CORREO.fullmatch(limpio(x)) else mal.append(n)
    return (list(dict.fromkeys(bien)), mal) if bien else None

def cuenta():
    c = {}
    try:
        with open(os.path.join(PRIVADO, 'correo.env'), encoding='utf-8') as h:
            for l in h:
                if '=' in l and not l.lstrip().startswith('#'): k, v = l.split('=', 1); c[k.strip()] = v.strip().strip('"\'')
    except (OSError, UnicodeDecodeError): return None
    return (c['EMAIL_FROM'], c['GMAIL_APP_PW']) if c.get('EMAIL_FROM') and c.get('GMAIL_APP_PW') else None

TEXTO = """Hola:

Abre este enlace en la computadora o el teléfono donde quieras descargar datos de driftSWA Scope:

{enlace}

Ese equipo queda habilitado y no tendrás que repetirlo. El enlace sirve {dias} días y hasta en {equipos} equipos.
Es personal: no lo reenvíes. Si no lo pediste, ignora este mensaje.

------------------------------

Hello,

Open this link on the computer or phone where you want to download data from driftSWA Scope:

{enlace}

That device stays enabled, so you only do this once. The link works for {dias} days and on up to {equipos} devices.
It is personal: please do not forward it. If you did not request it, ignore this message.

driftSWA Scope · SOPHyA
"""
_boton = '<p style="margin:20px 0"><a href="{enlace}" style="background:#111;color:#fff;padding:12px 18px;text-decoration:none;font-weight:bold">%s</a></p>'
HTML = ('<!doctype html><html><body style="font:16px/1.5 Arial,sans-serif;color:#222;max-width:560px">'
    '<p>Hola:</p><p>Abre este enlace en la computadora o el teléfono donde quieras descargar datos de <b>driftSWA Scope</b>:</p>'+_boton % 'Habilitar este equipo'+
    '<p>Ese equipo queda habilitado y no tendrás que repetirlo. El enlace sirve {dias} días y hasta en {equipos} equipos.<br>Es personal: no lo reenvíes. Si no lo pediste, ignora este mensaje.</p>'
    '<hr style="border:0;border-top:1px solid #ccc;margin:24px 0"><div lang="en"><p>Hello,</p><p>Open this link on the computer or phone where you want to download data from <b>driftSWA Scope</b>:</p>'+_boton % 'Enable this device'+
    '<p>That device stays enabled, so you only do this once. The link works for {dias} days and on up to {equipos} devices.<br>It is personal: please do not forward it. If you did not request it, ignore this message.</p></div>'
    '<p style="color:#666;font-size:13px">Si el botón no abre, copia esta dirección / If the button does not open, copy this address:<br><span style="word-break:break-all">{enlace}</span></p><p style="color:#666;font-size:13px">driftSWA Scope · SOPHyA</p></body></html>')

def mensaje(de, para, enlace):
    m = EmailMessage(policy=email.policy.SMTP); d = dict(enlace=enlace, dias=DIAS, equipos=EQUIPOS)
    m['Subject'] = 'driftSWA Scope: enlace para descargar datos / data download link'; m['From'] = f'driftSWA Scope <{de}>'; m['To'] = para; m['Auto-Submitted'] = 'auto-generated'
    m.set_content(TEXTO.format(**d)); m.add_alternative(HTML.format(**d), subtype='html'); return m

def enviar(para, enlace):
    if BANDEJA:
        os.makedirs(BANDEJA, exist_ok=True); escribir(os.path.join(BANDEJA, f'{time.time_ns()}.eml'), mensaje('pruebas@ejemplo.org', para, enlace).as_bytes()); return
    de, clave = cuenta()
    with smtplib.SMTP_SSL(*SERVIDOR, local_hostname='localhost', timeout=60, context=ssl.create_default_context()) as s: s.login(de, clave); s.send_message(mensaje(de, para, enlace))

class Accesos:
    def __init__(s, buzon, clave): s.b = buzon; s.clave = clave.encode(); s.memoria = os.path.join(TRABAJO, 'accesos.json'); s.falla = 0.; s.leida = None

    def quien(s, correo):
        """Seudónimo estable: sin la clave del servidor no se puede volver al correo."""
        return hmac.new(s.clave, f'descargas|{correo}'.encode(), hashlib.sha256).hexdigest()[:32]

    def personas(s):
        """Lo que recibe el buzón en cada latido. Quien ya no figura pierde sus equipos."""
        l = leer_lista(); ahora_ = None if l is None else (len(l[0]), len(l[1]))
        if ahora_ != s.leida: s.leida = ahora_; decir('accesos: sin lista de personas' if l is None else f'accesos: {ahora_[0]} personas' + (f', renglones que no se entienden: {l[1]}' if l[1] else ''))
        return {} if l is None else dict(people=[s.quien(c) for c in l[0]])

    def aviso(s): return [dict(id='st-correo', level='warn', code='manual', text=dict(es='No se están pudiendo enviar los enlaces de descarga. Contacta a algún miembro del grupo SOPHyA.', en='Download links cannot be sent at the moment. Please contact a member of the SOPHyA group.'))] if time.time()-s.falla < 86400 else []

    def cupo(s, quien):
        """Nadie puede llenarle la casilla a otra persona."""
        t = time.time(); m = {k: [x for x in v if t-x < 86400] for k, v in leer_json(s.memoria, {}).items()}; m = {k: v for k, v in m.items() if v}; suyos = m.setdefault(quien, [])
        if len(suyos) >= POR_DIA or (suyos and t-suyos[-1] < ENTRE): return False
        suyos.append(t); guardar_json(s.memoria, m); return True

    def atender(s, pedidos, fin):
        l = leer_lista(); gente = {huella(c): c for c in (l[0] if l else [])}
        for q in pedidos:
            if fin.is_set(): return                                   # siguen en el buzón
            try:
                correo = gente.get(q['mail'])
                if not correo: s.b.pedir('POST', f"access/{q['id']}", 4, json={}); decir('accesos: pedido de alguien que no está en la lista'); continue
                quien = s.quien(correo)
                if not s.cupo(quien): s.b.pedir('POST', f"access/{q['id']}", 4, json={}); decir('accesos: pedido repetido, no se envía otro'); continue
                codigo = base64.b32encode(os.urandom(16)).decode().lower().rstrip('=')
                s.b.pedir('POST', f"access/{q['id']}", 4, json=dict(hash=hashlib.sha256(codigo.encode()).hexdigest(), who=quien))
                s.intentar(correo, f"{WEB}#d={codigo}"+(f"&r={q['job']}" if q.get('job') else ''), fin)
            except Exception as e: decir('accesos: no se pudo resolver un pedido:', type(e).__name__)      # el detalle podría traer un correo

    def intentar(s, correo, enlace, fin):
        for espera in (5, 30, 0):
            try: enviar(correo, enlace); s.falla = 0.; decir('accesos: enlace enviado'); return
            except Exception as e: decir('accesos: no salió el correo:', type(e).__name__, getattr(e, 'smtp_code', ''))
            if fin.wait(espera): break
        s.falla = time.time()

if __name__ == '__main__':
    l = leer_lista(); print('lista:', 'falta, está vacía o no se puede leer' if l is None else f'{len(l[0])} personas' + (f'; revisa los renglones {l[1]}' if l[1] else '')); print('cuenta que envía:', 'lista' if cuenta() else 'falta configurar'); sys.exit(not (l and cuenta()))
