# driftSWA Scope

Simulador de derivadores para el Atlántico sudoccidental (32,8°S-59°S, 71°W-42°W): **https://sebacornnejo.github.io/driftswa-scope/**

Se marcan los puntos de lanzamiento, se elige el tipo de boya y la fuente de corrientes, y el pedido se calcula en un servidor.
Hermana de [dySWA Scope](https://sebacornnejo.github.io/dyswa-scope/).

- **Pasado reciente:** dónde estarían hoy boyas lanzadas hace 1, 2, 3, 5, 10 o 15 días, o de dónde viene el agua. Altimetría DUACS y GLOBCURRENT.
- **Pronóstico:** desde 3 días atrás hasta el final del pronóstico de GLORYS12, unos 10 días.
- **Boyas:** agua a 0 m, a 15 m o promedio, CARTHE y SVP. Fórmulas y respaldo en [docs/boyas.md](docs/boyas.md).
- **Motores:** [OpenDrift](https://opendrift.github.io/) y [Parcels](https://parcels-code.org/), por separado o para comparar.
- **Resultados:** abiertos o con contraseña, visibles 48 horas. Trayectorias en CSV y NetCDF.
- **Con poca conexión:** el resumen de un resultado pesa unos pocos KB; las trayectorias completas y la corriente se bajan solo si se piden.

## Cómo está armado

```
web/       aplicación estática (TypeScript, Vite, WebGL2), en GitHub Pages
buzon/     cola de pedidos y resultados con vencimiento (Cloudflare Workers, D1 y KV)
pipeline/  datos y cálculo (Python), en el servidor; solo sale hacia afuera
reglas.json  límites y opciones que comparten las tres partes
docs/      contrato entre las partes y física de las boyas
```

El contrato está en [docs/contrato.md](docs/contrato.md). La contraseña de un pedido cerrado no sale del navegador de quien la escribe:
viaja una clave derivada, con la que el servidor cifra el resultado.

## Desarrollo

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
python pipeline/datos.py             # baja corrientes (requiere cuenta de Copernicus Marine)
python pruebas/motores.py CARPETA    # los dos motores contra una referencia propia
python pruebas/servicio.py           # camino completo con el buzón local, incluidos cortes
```

En el servidor: `pipeline/datos.sh` cada tres horas y `pipeline/servicio.sh` cada minuto, por cron. `buzon/desplegar.py` publica el buzón y `pipeline/publicar.sh` la web.

## Créditos

Corrientes: [Copernicus Marine Service](https://marine.copernicus.eu/) (DUACS, GLOBCURRENT, GLORYS12). Costa: GSHHG. Batimetría: GEBCO.
Simulación: [OpenDrift](https://opendrift.github.io/) (Dagestad et al. 2018) y [Parcels](https://parcels-code.org/) (Delandmeter y van Sebille 2019).

Son simulaciones para planificar y explorar. No sirven para navegación ni para búsqueda y rescate.
