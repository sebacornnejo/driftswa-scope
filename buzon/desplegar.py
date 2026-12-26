#!/usr/bin/env python3
"""Despliega el buzón en Cloudflare por la API REST (wrangler no corre en este servidor).

Token en ~/.config/driftswa/cloudflare. Permisos de cuenta que necesita: Workers Scripts (editar),
Workers KV Storage (editar), D1 (editar) y Account Settings (leer).

    python3 buzon/desplegar.py --revisar            solo muestra qué existe
    python3 buzon/desplegar.py [--subdominio X]     crea o actualiza; se puede repetir
"""
import argparse
import json
import os
import re
import secrets
import sys
import time
import urllib.error
import urllib.request
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
API = "https://api.cloudflare.com/client/v4"
SCRIPT = "driftswa-buzon"
STORE = "driftswa"
COMPATIBILITY = "2025-09-01"
AGENT = "driftswa-despliegue/1"


class ApiError(Exception):
    def __init__(self, what, status, codes):
        Exception.__init__(self, "%s: HTTP %s %s" % (what, status, codes))
        self.status = status
        self.codes = [c for c, _ in codes]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    # una redirección se llevaría el token a otro sitio
    def redirect_request(self, *args):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def fetch(url, method="GET", data=None, headers=None):
    request = urllib.request.Request(url, data=data, method=method, headers=dict(headers or {}, **{"User-Agent": AGENT}))
    try:
        with OPENER.open(request, timeout=60) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


class Cloudflare:
    def __init__(self, base, token):
        self.base = base.rstrip("/")
        self.auth = "Bearer " + token

    def call(self, method, path, body=None, raw=None, content_type="application/json"):
        headers = {"Authorization": self.auth}
        data = raw
        if body is not None:
            data = json.dumps(body).encode()
        if data is not None:
            headers["Content-Type"] = content_type
        status, answer = fetch(self.base + path, method, data, headers)
        try:
            reply = json.loads(answer.decode())
        except ValueError:
            reply = {}
        if status >= 300 or not reply.get("success"):
            codes = [(e.get("code"), e.get("message")) for e in reply.get("errors") or []]
            raise ApiError("%s %s" % (method, path.split("?")[0]), status, codes)
        return reply

    def every(self, path, per_page):
        page = 1
        while True:
            reply = self.call("GET", "%s?per_page=%d&page=%d" % (path, per_page, page))
            for item in reply["result"]:
                yield item
            total = (reply.get("result_info") or {}).get("total_count", 0)
            if not reply["result"] or page * per_page >= total:
                return
            page += 1


def read_rules():
    with open(os.path.join(HERE, "worker.js"), encoding="utf-8") as f:
        match = re.search(r"/\*REGLAS\*/(.*?)/\*FIN REGLAS\*/", f.read(), re.S)
    with open(os.path.join(HERE, "..", "reglas.json"), encoding="utf-8") as f:
        rules = json.load(f)
    if not match or json.loads(match.group(1)) != rules:
        sys.exit("La constante REGLAS de worker.js no coincide con reglas.json: actualízala antes de desplegar.")


def read_token(folder):
    path = os.path.join(folder, "cloudflare")
    try:
        with open(path, encoding="ascii") as f:
            token = f.read().strip()
    except (OSError, UnicodeError):
        sys.exit("No se puede leer el token: guárdalo en %s (modo 600)." % path)
    # el mensaje de error de http.client mostraría la cabecera entera
    if not re.fullmatch(r"[\x21-\x7e]+", token):
        sys.exit("El archivo %s tiene que contener solo el token." % path)
    return token


def read_config(folder):
    try:
        with open(os.path.join(folder, "buzon.json"), encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return {}
    except ValueError:
        sys.exit("buzon.json está dañado; revísalo o bórralo (se generará un secreto nuevo).")


def write_config(folder, config):
    os.makedirs(folder, mode=0o700, exist_ok=True)
    path = os.path.join(folder, "buzon.json")
    temp = path + ".nuevo"
    if os.path.exists(temp):
        os.remove(temp)
    with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as f:
        json.dump(config, f, indent=2)
        f.write("\n")
    os.replace(temp, path)


def find_account(cf, wanted):
    accounts = list(cf.every("/accounts", 50))
    if wanted:
        accounts = [a for a in accounts if a["id"] == wanted]
    if len(accounts) != 1:
        listing = "".join("\n  %s  %s" % (a["id"], a["name"]) for a in accounts)
        sys.exit("Hace falta elegir una cuenta con --cuenta ID (el token ve %d):%s" % (len(accounts), listing))
    return accounts[0]["id"]


def find_database(cf, root):
    reply = cf.call("GET", "%s/d1/database?name=%s&per_page=100" % (root, STORE))
    return next((d["uuid"] for d in reply["result"] if d["name"] == STORE), None)


def find_namespace(cf, root):
    return next((n["id"] for n in cf.every(root + "/storage/kv/namespaces", 100) if n["title"] == STORE), None)


def find_subdomain(cf, root):
    try:
        result = cf.call("GET", root + "/workers/subdomain")["result"]
    except ApiError as e:
        # 10007: la cuenta todavía no eligió subdominio
        if e.status == 404 or 10007 in e.codes:
            return None
        raise
    return (result or {}).get("subdomain") or None


def schema():
    with open(os.path.join(HERE, "esquema.sql"), encoding="utf-8") as f:
        return "".join(line for line in f if not line.lstrip().startswith("--"))


def upload(cf, root, database, namespace, secret, origins):
    metadata = {
        "main_module": "worker.js",
        "compatibility_date": COMPATIBILITY,
        "bindings": [
            {"type": "d1", "name": "DB", "id": database},
            {"type": "kv_namespace", "name": "KV", "namespace_id": namespace},
            {"type": "secret_text", "name": "SECRETO", "text": secret},
            {"type": "plain_text", "name": "ORIGINS", "text": origins},
        ],
    }
    with open(os.path.join(HERE, "worker.js"), "rb") as f:
        code = f.read()
    boundary = uuid.uuid4().hex
    parts = [
        ("metadata", "", "application/json", json.dumps(metadata).encode()),
        ("worker.js", '; filename="worker.js"', "application/javascript+module", code),
    ]
    body = b"".join(
        ('--%s\r\nContent-Disposition: form-data; name="%s"%s\r\nContent-Type: %s\r\n\r\n' % (boundary, name, extra, kind)).encode()
        + content
        + b"\r\n"
        for name, extra, kind, content in parts
    ) + ("--%s--\r\n" % boundary).encode()
    cf.call("PUT", "%s/workers/scripts/%s" % (root, SCRIPT), raw=body, content_type="multipart/form-data; boundary=" + boundary)


def check_status(url, wait):
    # un subdominio recién creado tarda unos minutos en resolver
    for attempt in range(10):
        if attempt:
            time.sleep(wait)
        try:
            status, answer = fetch(url + "/v1/status")
            if status == 200 and json.loads(answer.decode()).get("v") == 1:
                return True
        except (OSError, ValueError):
            pass
    return False


def review(cf, root, config):
    subdomain = find_subdomain(cf, root)
    scripts = cf.call("GET", root + "/workers/scripts")["result"]
    print("base D1 %s: %s" % (STORE, find_database(cf, root) or "no existe"))
    print("espacio KV %s: %s" % (STORE, find_namespace(cf, root) or "no existe"))
    print("worker %s: %s" % (SCRIPT, "existe" if any(s["id"] == SCRIPT for s in scripts) else "no existe"))
    print("subdominio workers.dev: %s" % (subdomain or "sin elegir"))
    print("secreto en buzon.json: %s" % ("sí" if config.get("secreto") else "no"))
    print("url en buzon.json: %s" % config.get("url", "sin registrar"))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--revisar", action="store_true", help="solo mostrar qué existe")
    parser.add_argument("--subdominio", help="subdominio workers.dev a crear si la cuenta no tiene")
    parser.add_argument("--cuenta", help="id de la cuenta, si el token ve más de una")
    parser.add_argument("--origenes", help="orígenes CORS extra, separados por coma (se recuerdan)")
    parser.add_argument("--api", default=API, help=argparse.SUPPRESS)
    parser.add_argument("--url", help=argparse.SUPPRESS)
    parser.add_argument("--espera", type=float, default=15, help=argparse.SUPPRESS)
    parser.add_argument("--config", default=os.path.expanduser("~/.config/driftswa"), help=argparse.SUPPRESS)
    args = parser.parse_args()

    read_rules()
    cf = Cloudflare(args.api, read_token(args.config))
    config = read_config(args.config)
    root = "/accounts/" + find_account(cf, args.cuenta)
    if args.revisar:
        review(cf, root, config)
        return

    database = find_database(cf, root)
    if not database:
        database = cf.call("POST", root + "/d1/database", {"name": STORE})["result"]["uuid"]
        print("base D1 creada")
    namespace = find_namespace(cf, root)
    if not namespace:
        namespace = cf.call("POST", root + "/storage/kv/namespaces", {"title": STORE})["result"]["id"]
        print("espacio KV creado")
    cf.call("POST", "%s/d1/database/%s/query" % (root, database), {"sql": schema()})
    print("esquema aplicado")

    if not config.get("secreto"):
        config["secreto"] = secrets.token_urlsafe(32)
        print("secreto nuevo generado (queda en buzon.json)")
    if args.origenes is not None:
        config["origenes"] = args.origenes
    # se guarda antes de subirlo: un corte no puede dejar en Cloudflare un secreto que nadie tiene
    write_config(args.config, config)
    upload(cf, root, database, namespace, config["secreto"], config.get("origenes", ""))
    print("worker subido")

    subdomain = find_subdomain(cf, root)
    if not subdomain:
        if not args.subdominio:
            sys.exit(
                "La cuenta no tiene subdominio workers.dev. Elige uno en el panel (Workers & Pages) "
                "o repite con --subdominio NOMBRE."
            )
        cf.call("PUT", root + "/workers/subdomain", {"subdomain": args.subdominio})
        subdomain = args.subdominio
        print("subdominio creado")
    cf.call("POST", "%s/workers/scripts/%s/subdomain" % (root, SCRIPT), {"enabled": True})

    config["url"] = args.url or "https://%s.%s.workers.dev" % (SCRIPT, subdomain)
    write_config(args.config, config)
    print("buzón en %s" % config["url"])
    if not check_status(config["url"], args.espera):
        sys.exit("Desplegado, pero GET /v1/status todavía no responde; repite el comando en unos minutos.")
    print("GET /v1/status responde")


if __name__ == "__main__":
    try:
        main()
    except ApiError as e:
        sys.exit("Cloudflare rechazó el pedido. %s" % e)
    except OSError as e:
        sys.exit("Sin conexión con Cloudflare: %s" % e)
