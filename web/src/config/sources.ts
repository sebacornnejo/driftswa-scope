import type { Text } from '../contract';

interface Source {
  name: string;
  url: string;
  /** qué aporta, para la lista de «De dónde salen los datos» */
  what: Text;
}

/** Datos y herramientas de terceros, en el orden en que se listan. */
const all = {
  duacs: {
    name: 'Copernicus Marine · DUACS',
    url: 'https://doi.org/10.48670/moi-00149',
    what: { es: 'corriente geostrófica por altimetría', en: 'geostrophic current from altimetry' },
  },
  globcurrent: {
    name: 'Copernicus Marine · GLOBCURRENT',
    url: 'https://doi.org/10.48670/mds-00327',
    what: { es: 'corriente horaria a 0 y 15 m, con viento y marea', en: 'hourly current at 0 and 15 m, with wind and tide' },
  },
  glorys: {
    name: 'Copernicus Marine · GLORYS12',
    url: 'https://doi.org/10.48670/moi-00016',
    what: { es: 'pronóstico de corrientes', en: 'forecast of currents' },
  },
  fes2014: {
    name: 'FES2014',
    url: 'https://os.copernicus.org/articles/17/615/2021/',
    what: { es: 'marea del pronóstico (LEGOS, NOVELTIS, CLS y CNES)', en: 'tide in the forecast (LEGOS, NOVELTIS, CLS and CNES)' },
  },
  mfwam: {
    name: 'Météo-France · MFWAM',
    url: 'https://doi.org/10.48670/moi-00017',
    what: { es: 'oleaje del pronóstico (deriva de Stokes)', en: 'waves in the forecast (Stokes drift)' },
  },
  fes2022: {
    name: 'FES2022',
    url: 'https://www.aviso.altimetry.fr/en/data/products/auxiliary-products/global-tide-fes.html',
    what: { es: 'marea de GLOBCURRENT (LEGOS, NOVELTIS y CLS, con fondos del CNES)', en: 'tide in GLOBCURRENT (LEGOS, NOVELTIS and CLS, funded by CNES)' },
  },
  mdt: {
    name: 'CNES-CLS18',
    url: 'https://www.aviso.altimetry.fr/en/data/products/auxiliary-products/mdt.html',
    what: { es: 'topografía dinámica media', en: 'mean dynamic topography' },
  },
  opendrift: {
    name: 'OpenDrift',
    url: 'https://opendrift.github.io/',
    what: { es: 'cálculo de trayectorias', en: 'trajectory calculation' },
  },
  parcels: {
    name: 'Parcels',
    url: 'https://parcels-code.org/',
    what: { es: 'cálculo de trayectorias', en: 'trajectory calculation' },
  },
  gebco: {
    name: 'GEBCO 2026',
    url: 'https://doi.org/10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa',
    what: { es: 'profundidad', en: 'depth' },
  },
  gshhg: {
    name: 'GSHHG',
    url: 'https://www.soest.hawaii.edu/pwessel/gshhg/',
    what: { es: 'línea de costa', en: 'coastline' },
  },
  maplibre: {
    name: 'MapLibre',
    url: 'https://maplibre.org/',
    what: { es: 'dibujo del mapa', en: 'map drawing' },
  },
} satisfies Record<string, Source>;

export type SourceId = keyof typeof all;
export const sources: Record<SourceId, Source> = all;
