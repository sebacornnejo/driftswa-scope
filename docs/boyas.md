# Qué corriente siente cada boya

Fórmulas que usa `pipeline/campo.py` y de dónde salen. Los dos motores reciben el mismo campo, ya combinado.

`us0` es la deriva de Stokes en superficie, `W` el viento a 10 m.

| Cuerpo | GLORYS12 | GLOBCURRENT | Altimetría (DUACS) |
|---|---|---|---|
| Agua a 0 m | `uo(0,49 m) + marea + us0` | geostrófica + Ekman(0 m) + marea | geostrófica |
| Agua a 15 m | `uo(15,81 m) + marea` | geostrófica + Ekman(15 m) + marea | no |
| Promedio 0-15 m | promedio de 11 niveles, pesado por espesor, + marea | promedio de 0 y 15 m | no |
| CARTHE con ancla | `uo(0,49 m) + marea + 0,6·us0` | como agua a 0 m (con advertencia) | no |
| SVP con ancla | como agua a 15 m | como agua a 15 m | geostrófica (con advertencia) |

Ekman, marea y oleaje se incluyen solo si la persona los pide.

- **GLOBCURRENT ya trae todo sumado.** `uo` es geostrófica + Ekman + marea; las componentes se separan restando `ue` y `utide`.
  No se le suma oleaje: el Ekman se ajustó con boyas y ya contiene parte del efecto (Mulet et al. 2021).
- **GLORYS12 no trae marea ni oleaje.** Se suman desde el conjunto horario de superficie del mismo producto (`merged-uv`), que declara sus fuentes:
  marea de FES2014 (Lyard et al. 2021) y deriva de Stokes de MFWAM, el modelo de olas de Météo-France. La marea es barotrópica: vale para toda la capa.
- **La marea es la astronómica.** La de GLOBCURRENT es FES2022 (Carrere et al. 2022). Ninguna incluye la marea meteorológica, y con celdas de 1/12° y 1/8° es menos confiable en golfos y bocas angostas.
- **El promedio 0-15 m es exploratorio:** no corresponde a ninguna boya real.
- **Se supone que el ancla está puesta**, y por eso no se usa viento. El deslizamiento medido es de 0,7 cm/s con 10 m/s de viento en la SVP
  (Niiler y Paduan 1995) y menor que 0,5 % del viento en la CARTHE (Novelli et al. 2017).
- **CARTHE:** sigue los primeros 60 cm. El factor 0,6 es el promedio del perfil de Phillips en esa capa con unos 8 m/s de viento; con 6 m/s sería 0,52 y con 15 m/s 0,78.
- **SVP con altimetría:** aceptable en talud y océano abierto; en la plataforma faltan justamente el viento y la marea, que ahí dominan.

## Incertidumbre

El primer derivador de cada punto sale exactamente de ahí y no lleva azar. Los demás se reparten en el radio elegido y suman:

- **Turbulencia no resuelta:** paseo al azar con difusividad K. Por defecto 10 m²/s, el valor de Okubo (1971) para celdas de 1/8°.
- **Error de la corriente:** una velocidad al azar propia de cada derivador, que se renueva en unos 3 días. Por defecto 0,1 m/s. Con K sola la nube queda
  demasiado angosta: unos 3 km a los 3 días, contra más de 30 km de error medio observado. El valor es orientativo, no está calibrado en la región.

Error medio mundial de este tipo de simulaciones: 12-15 km a las 24 h y 31-40 km a las 72 h (Drillet et al. 2019). En la Confluencia supera los 65 km a las 72 h.
Para la plataforma patagónica no hay validación publicada.

## Referencias

- Breivik, Bidlot y Janssen 2016, *Ocean Modelling* 100, 49. doi:10.1016/j.ocemod.2016.01.005
- Carrere et al. 2022, *new FES2022 Tidal atlas*, OSTST. doi:10.24400/527896/a01-2024.004 (datos)
- Drillet et al. 2019, EGU: deriva de más de 2000 boyas con campos de Copernicus Marine.
- Lumpkin, Özgökmen y Centurioni 2017, *Annu. Rev. Mar. Sci.* 9, 59. doi:10.1146/annurev-marine-010816-060641
- Lyard et al. 2021, *Ocean Sci.* 17, 615. doi:10.5194/os-17-615-2021
- Moerman et al. 2024, arXiv:2409.20096: OpenDrift y Parcels dan lo mismo con igual esquema.
- Mulet et al. 2021, *Ocean Sci.* 17, 789. doi:10.5194/os-17-789-2021
- Niiler y Paduan 1995, *J. Phys. Oceanogr.* 25, 2819.
- Novelli et al. 2017, *J. Atmos. Oceanic Technol.* 34, 2509. doi:10.1175/JTECH-D-17-0055.1
- Okubo 1971, *Deep-Sea Res.* 18, 789. doi:10.1016/0011-7471(71)90046-5
- Poulain, Centurioni y Özgökmen 2022, *Sensors* 22, 353. doi:10.3390/s22010353
- Röhrs et al. 2021, *J. Oper. Oceanogr.* doi:10.1080/1755876X.2021.1903221
- Sutherland et al. 2020, *J. Atmos. Oceanic Technol.* 37, 1943. doi:10.1175/JTECH-D-20-0013.1
