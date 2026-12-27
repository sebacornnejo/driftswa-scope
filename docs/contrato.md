# Contrato entre la web, el buzón y el servidor de cálculo

```
navegador ──pedido──▶ buzón (Cloudflare Worker + D1 + KV) ◀──consulta cada pocos segundos── servidor de cálculo
          ◀─resultado─                                    ──resultado──▶
```

El servidor de cálculo solo sale hacia afuera. La web es estática (GitHub Pages) y no lleva ninguna clave.
Tipos: `web/src/contract.ts`. Límites, opciones y compatibilidades: `reglas.json`, que leen las tres partes.

## Despliegue de un pedido en simulaciones

Orden fijo, igual en TypeScript y en Python (`tests/casos_corridas.json` lo comprueba en los dos):

```
para cada modelo de reglas.models que esté en spec.models
  para cada duración: past = spec.back ordenado de menor a mayor; forecast = [spec.hours]
    para cada fuente de reglas.modes[spec.mode] que esté en spec.sources
      para cada cuerpo de reglas.bodies que esté en spec.bodies
        si reglas.compat[fuente][cuerpo] != "no": corrida {id: modelo.fuente.cuerpo.horas}
```

Un pedido es válido si:
- `name` tiene entre 1 y 60 caracteres sin contar espacios de los bordes, sin caracteres de control;
- hay entre 1 y `limits.points` puntos, dentro de `region`, con `n` entero entre 1 y `limits.perPoint`;
- la suma de `n` no pasa de `limits.perRun`; hay entre 1 y `limits.runs` corridas; suma de `n` × corridas ≤ `limits.tracks`;
- `radius` está en 0..radius.max y `diffusion` en 0..diffusion.max; `noise` en 0..noise.max; `v` = 1;
- past: `back` no vacío, sin repetidos y contenido en `reglas.back`; `sense` 1 o -1; `start` null; `hours` 0;
- forecast: `back` vacío; `sense` 1; `hours` en `reglas.hours`; `start` en hora UTC en punto. Que `start` caiga entre
  72 h atrás (contadas desde la hora en punto en curso) y el final del pronóstico lo controla la web con `/v1/status` y vuelve a controlarlo el servidor;
- `sources`, `bodies` y `models` no vacíos, sin repetidos y conocidos; `sources` dentro de `modes[mode]`;
- `ekman`, `tide` y `stokes` son booleanos.

El resultado de cada corrida tiene una posición cada 3600 s si dura hasta 120 h y cada 10800 s si dura más (`sampling`).

## API del buzón (`/v1`)

JSON en UTF-8. CORS solo para `https://sebacornnejo.github.io` (y los orígenes de prueba de la variable `ORIGINS`).
Errores: `{"error": ApiError}` con 400 invalid, 403 forbidden, 404 gone, 409 full, 429 daily | visitor, 503 unavailable.

| Pública | |
|---|---|
| `GET /v1/status` | `Status` |
| `GET /v1/jobs` | `{jobs: Job[], now: ISO}`, de la más nueva a la más vieja |
| `GET /v1/jobs/:id` | `Job` |
| `POST /v1/jobs` | cuerpo `NewJob` (≤ 16 KB) → 201 `Job` |
| `DELETE /v1/jobs/:id` | cabecera `X-Owner: <secreto>`; borra si SHA-256(secreto) = `owner` → 204 |
| `GET /v1/jobs/:id/:part` | bytes de `summary`, `tracks` o `fields`; inmutable |
| `POST /v1/access` | `{mail, job?}`, con `mail` = huella del correo → 202 `{ok: true}`, siempre igual |
| `POST /v1/access/open` | `{code}` del enlace → 201 `{key}`, la llave de ese equipo; 404 si venció o ya se usó |
| `POST /v1/access/check` | `{key}` → `{ok}`; `false` si el equipo ya no está autorizado |

| Servidor de cálculo, `Authorization: Bearer <secreto>` | |
|---|---|
| `POST /v1/worker/claim` | `{max, fresh?}` → `{jobs: [{id, name, spec, lock?, created, tries}]}`; pasa de queued a running de forma atómica. Un running sin novedades por 20 min vuelve a la cola; al tercer intento queda failed/timeout. Con `fresh: true` (solo la primera consulta tras arrancar el servidor) todos los running vuelven a la cola sin esperar, con la misma cuenta de intentos, y pueden salir en ese mismo claim. Trae además `asks: [{id, mail, job}]`, los pedidos de acceso sin resolver |
| `POST /v1/worker/access/:id` | `{hash, who}` crea el enlace y borra el pedido de acceso; `{}` solo lo borra |
| `POST /v1/worker/jobs/:id` | `{progress}` o `{state: "failed", fail}` |
| `PUT /v1/worker/jobs/:id/:part` | bytes; se guarda en KV con vencimiento |
| `POST /v1/worker/jobs/:id/done` | `{bytes}` → ready, `expires` = ahora + keepHours, borra `spec`, `lock.key` y la huella del visitante |
| `DELETE /v1/worker/jobs/:id` | borra cualquier pedido, para quien administra (`pipeline/pedidos.py`) |
| `POST /v1/worker/beat` | `{sources, notices, people?}` → `{queued, running}`; guarda el estado y limpia vencidos |

Límites que controla el buzón: `active` (queued + running + ready), `perDay` (día UTC), y por visitante 6 en curso a la vez y 15 por día
(todo un barco puede salir por la misma IP). La IP no se guarda: solo HMAC-SHA256(IP + día) con el secreto, y se borra al terminar.
Un pedido queued o running que nadie completó vence a las 72 h.

## Descargas autorizadas

Los botones CSV y NetCDF aparecen en los equipos habilitados. La lista de personas es un archivo privado del servidor de cálculo.

1. La persona escribe su correo. El navegador envía `SHA-256("driftswa-descargas|" + correo)`, con el correo en NFKC, sin espacios y en minúsculas. El correo no viaja ni llega al buzón.
2. El servidor hace la misma cuenta con su lista. Si coincide, registra la huella de un código al azar y envía el enlace `#d=código&r=pedido` a esa dirección. Si no, borra el pedido. La web muestra lo mismo en los dos casos.
3. Al abrir el enlace, la página cambia el código por una llave propia del equipo, que queda en `localStorage` como `driftswa-device`. Hace falta que la página lo pida: un filtro de correo que solo visita la dirección no gasta el enlace.
4. Un enlace sirve 3 días y para 5 equipos. Un equipo sin uso se olvida a los 180 días.
5. En cada latido va `people`: un seudónimo por persona, HMAC-SHA256 con el secreto. El buzón borra los enlaces y equipos de quien ya no está. Si la lista no se puede leer o está vacía, `people` no va y nadie pierde el acceso.
6. Sin conexión, el equipo sigue habilitado: solo un `ok: false` del buzón quita el permiso.

Límites: 20 pedidos de acceso por visitante y 100 en total por día UTC; por persona, un correo por minuto y seis por día.
El buzón guarda huellas del código y de la llave, nunca el valor. El permiso habilita los botones: la web recibe las trayectorias para dibujarlas.

## Pedidos cerrados

1. El navegador genera 16 bytes de sal y deriva 32 bytes con PBKDF2-SHA256, 310 000 vueltas, sobre la contraseña en UTF-8 (NFC).
2. Manda la sal y la clave derivada; la contraseña no sale del equipo. La ficha pública muestra nombre, estado y sal, nunca los puntos.
3. El servidor cifra cada parte con AES-256-GCM: `12 bytes de nonce | datos cifrados | 16 bytes de etiqueta`. Datos asociados: `id/parte` en UTF-8.
4. Quien tiene la contraseña baja, deriva y descifra en su navegador. Contraseña equivocada = falla la etiqueta.

## Partes del resultado

**summary**: gzip(JSON `Summary`).

**fields**: gzip( uint32 LE cantidad N | N × uint32 LE largo | N bloques ). Cada bloque es un campo de `codec.py` (ya comprimido) con las
bandas `u` y `v` en m/s: corriente media, durante la simulación, que vio ese derivador. `RunSummary.field` es el índice.

**tracks**: gzip( uint32 LE largo de cabecera | cabecera JSON | bloques en el orden de la cabecera ).
Cabecera: `{"v":1,"q":10000,"runs":[{"id","nt","n"}]}`. Bloque de cada corrida, sin relleno, enteros little-endian:

| campo | tipo | cantidad |
|---|---|---|
| `lon0`, `lat0`: salida en 1/q grados | int32 | n + n |
| `end`: último instante válido | uint16 | n |
| `why`: 0 llegó, 1 varó, 2 salió de la región o de los datos | uint8 | n |
| `point`: punto de lanzamiento | uint8 | n |
| `dlon` y después `dlat`: byte bajo de todos y después byte alto de todos | uint8 | 2 × n × (nt-1) cada uno |

`dlon` y `dlat` son int16 con la diferencia de la diferencia en 1/q grados: posición entera P[k] (P[0] = salida), D[k] = P[k]-P[k-1] con
D[0] = 0, y se guarda E[k] = D[k]-D[k-1] módulo 65536, ordenado por derivador y dentro de cada uno por instante (k = 1..nt-1).
Después de `end` la posición se repite.

## Códigos

`Summary.warnings`: `failed` (alguna simulación falló y no está), `surface` (no había marea ni oleaje de GLORYS12: se calculó sin ellos),
`land` (algún punto cae en tierra o donde esa fuente no tiene datos), `stale` (la fuente tenía más de 3 días de atraso). La web agrega las que
salen del propio pedido o de las cuentas: plazo largo, plataforma, promedio exploratorio, varados y salidos.

`Status.notices`: el `id` es `st-` más la fuente (`st-duacs`, `st-globcurrent`, `st-glorys`, `st-surface`), `st-datos` si la descarga lleva más de 30 h
sin completarse y `st-calculo` si hubo 3 fallas en 6 h; estos dos van sin `source`. `code` es `stale`, `download`, `compute` o `manual`.
