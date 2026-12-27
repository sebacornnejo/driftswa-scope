# driftSWA Scope

[Español](#español) · [English](#english)

## Español

Simulador de derivadores para el Atlántico Sudoccidental (32,8°S-59°S, 71°O-42°O): **https://sebacornnejo.github.io/driftswa-scope/**

Se marcan los puntos de lanzamiento, se elige el tipo de boya y la fuente de corrientes, y el pedido se calcula en un servidor.
Hermana de [dySWA Scope](https://sebacornnejo.github.io/dyswa-scope/).

- **Pasado reciente:** dónde estarían hoy boyas lanzadas hace 1, 2, 3, 5, 10 o 15 días, o de dónde viene el agua. Altimetría DUACS y GLOBCURRENT.
- **Pronóstico:** desde 3 días atrás hasta el final del pronóstico de GLORYS12, unos 10 días.
- **Boyas:** agua a 0 m, a 15 m o promedio, CARTHE y SVP. Fórmulas y respaldo en [docs/boyas.md](docs/boyas.md).
- **Motores:** [OpenDrift](https://opendrift.github.io/) y [Parcels](https://parcels-code.org/), por separado o para comparar.
- **Resultados:** abiertos o con contraseña, visibles 48 horas. Las personas autorizadas pueden descargar las trayectorias en CSV y NetCDF: reciben por correo un enlace que habilita su equipo una sola vez.
- **Con poca conexión:** el resumen de un resultado pesa unos pocos KB; las trayectorias completas y la corriente se descargan solo si se piden.

### Cómo está organizado

```
web/       aplicación estática (TypeScript, Vite, WebGL2), en GitHub Pages
buzon/     cola de pedidos y resultados con vencimiento (Cloudflare Workers, D1 y KV)
pipeline/  datos y cálculo (Python), en el servidor; solo sale hacia afuera
reglas.json  límites y opciones que comparten las tres partes
docs/      contrato entre las partes y física de las boyas
```

El contrato está en [docs/contrato.md](docs/contrato.md). La contraseña de un pedido cerrado no sale del navegador de quien la escribe:
viaja una clave derivada, con la que el servidor cifra el resultado.

### Desarrollo

```bash
cd web && npm ci
npm run dev          # interfaz
npm test             # pruebas
npm run build        # compila en web/dist
node buzon/local.mjs                 # buzón local, puerto 5195
node --test buzon/pruebas/*.test.mjs # pruebas del buzón
```

Cálculo: dos entornos de conda, uno con `opendrift copernicusmarine cryptography netcdf4 shapely` y otro con `parcels xarray`.

```bash
python pipeline/datos.py             # descarga corrientes (requiere cuenta de Copernicus Marine)
python pruebas/motores.py CARPETA    # los dos motores contra una referencia propia
python pruebas/accesos.py            # lista de personas y correos, sin enviar nada
python pruebas/servicio.py           # camino completo con el buzón local, incluidos cortes
```

Las descargas necesitan dos archivos privados en `~/.config/driftswa/`: `autorizados.txt` (un correo por línea) y `correo.env` (la cuenta que envía).
`python pipeline/accesos.py` los revisa sin mostrarlos. Nunca van al repositorio.

En el servidor: `pipeline/datos.sh` cada tres horas y `pipeline/servicio.sh` cada minuto, por cron. `buzon/desplegar.py` publica el buzón y `pipeline/publicar.sh` la web.

### Créditos

Corrientes: [Copernicus Marine Service](https://marine.copernicus.eu/) (DUACS, GLOBCURRENT, GLORYS12).
Marea: [FES2014 y FES2022](https://www.aviso.altimetry.fr/en/data/products/auxiliary-products/global-tide-fes.html) (LEGOS, NOVELTIS, CLS y CNES). Oleaje: [MFWAM](https://doi.org/10.48670/moi-00017) (Météo-France). Costa: GSHHG. Batimetría: GEBCO.
Simulación: [OpenDrift](https://opendrift.github.io/) (Dagestad et al. 2018) y [Parcels](https://parcels-code.org/) (Delandmeter y van Sebille 2019).

Son simulaciones para planificar y explorar. No sirven para navegación ni para búsqueda y rescate.

## English

Drifter simulator for the Southwestern Atlantic (32.8°S-59°S, 71°W-42°W): **https://sebacornnejo.github.io/driftswa-scope/**

You mark the release points, choose the type of drifter and the source of currents, and a server computes the request.
Sister site of [dySWA Scope](https://sebacornnejo.github.io/dyswa-scope/).

- **Recent past:** where drifters released 1, 2, 3, 5, 10 or 15 days ago would be today, or where the water comes from. DUACS altimetry and GLOBCURRENT.
- **Forecast:** from 3 days ago to the end of the GLORYS12 forecast, about 10 days.
- **Drifters:** water at 0 m, at 15 m or averaged, CARTHE and SVP. Formulas and sources in [docs/boyas.md](docs/boyas.md) (in Spanish).
- **Engines:** [OpenDrift](https://opendrift.github.io/) and [Parcels](https://parcels-code.org/), on their own or side by side.
- **Results:** open or password-protected, available for 48 hours. Authorised people can download the trajectories in CSV and NetCDF: they receive a link by email that enables their device once.
- **On a poor connection:** the summary of a result is only a few KB; the full trajectories and the current are downloaded only on request.

### How it is organised

```
web/       static app (TypeScript, Vite, WebGL2), on GitHub Pages
buzon/     queue of requests and results that expire (Cloudflare Workers, D1 and KV)
pipeline/  data and computation (Python), on the server; outgoing connections only
reglas.json  limits and options shared by the three parts
docs/      contract between the parts and physics of the drifters (in Spanish)
```

The contract is in [docs/contrato.md](docs/contrato.md). The password of a locked request never leaves the browser of the person who
types it: what travels is a derived key, which the server uses to encrypt the result.

### Development

```bash
cd web && npm ci
npm run dev          # interface
npm test             # tests
npm run build        # builds into web/dist
node buzon/local.mjs                 # local queue, port 5195
node --test buzon/pruebas/*.test.mjs # queue tests
```

Computation: two conda environments, one with `opendrift copernicusmarine cryptography netcdf4 shapely` and another with `parcels xarray`.

```bash
python pipeline/datos.py             # downloads currents (needs a Copernicus Marine account)
python pruebas/motores.py FOLDER     # both engines against an independent reference
python pruebas/accesos.py            # list of people and emails, without sending anything
python pruebas/servicio.py           # full path with the local queue, including outages
```

Downloads need two private files in `~/.config/driftswa/`: `autorizados.txt` (one email per line) and `correo.env` (the sending account).
`python pipeline/accesos.py` checks them without showing them. They never go into the repository.

On the server: `pipeline/datos.sh` every three hours and `pipeline/servicio.sh` every minute, through cron. `buzon/desplegar.py` deploys the queue and `pipeline/publicar.sh` the site.

### Credits

Currents: [Copernicus Marine Service](https://marine.copernicus.eu/) (DUACS, GLOBCURRENT, GLORYS12).
Tide: [FES2014 and FES2022](https://www.aviso.altimetry.fr/en/data/products/auxiliary-products/global-tide-fes.html) (LEGOS, NOVELTIS, CLS and CNES). Waves: [MFWAM](https://doi.org/10.48670/moi-00017) (Météo-France). Coastline: GSHHG. Bathymetry: GEBCO.
Simulation: [OpenDrift](https://opendrift.github.io/) (Dagestad et al. 2018) and [Parcels](https://parcels-code.org/) (Delandmeter and van Sebille 2019).

These are simulations for planning and exploring. They are not for navigation or for search and rescue.
