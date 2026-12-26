import type { Field, GeoData, LngLat } from '../contract';
import { DYSWA } from '../config/api';
import { decodeField, unpackIsobaths, unpackLand } from '../data/codec';
import { pull } from '../data/net';
import { rules } from '../lib/rules';
import { buildLandIndex, type LandIndex } from '../nav/geodesy';

export const world = {
  geo: null as GeoData | null,
  land: null as LandIndex | null,
  /** corriente del último día que publicó dySWA Scope */
  today: null as Field | null,
};

export const inRegion = ([lon, lat]: LngLat): boolean => {
  const [w, s, e, n] = rules.region;
  return lon >= w && lon <= e && lat >= s && lat <= n;
};

/**
 * En la plataforma patagónica (menos de 200 m). Hacia el oeste se cruza la isobata un número par de veces
 * antes de llegar al continente; al sur de la Isla de los Estados ya no hay continente y no vale.
 */
export function onShelf([lon, lat]: LngLat): boolean {
  if (!world.geo || lat < -55) return false;
  let cuts = 0;
  for (const f of world.geo.isobaths.features) {
    if (f.properties.depth !== 200) continue;
    const c = f.geometry.coordinates;
    for (let i = 1; i < c.length; i++) {
      const [x0, y0] = c[i - 1];
      const [x1, y1] = c[i];
      if (y0 > lat !== y1 > lat && x0 + ((lat - y0) / (y1 - y0)) * (x1 - x0) < lon) cuts++;
    }
  }
  return cuts % 2 === 0;
}

const json = async <T>(url: URL, init?: RequestInit): Promise<T> => JSON.parse(new TextDecoder().decode(await pull(url, init))) as T;

export async function loadGeo(): Promise<GeoData> {
  const get = <T>(n: string) => json<T>(new URL(`geo/${n}.json`, document.baseURI));
  const [land, isobaths, places] = await Promise.all([
    get<number[][][]>('land').then(unpackLand),
    get<Record<string, number[][]>>('isobaths').then(unpackIsobaths),
    get<GeoData['places']>('places'),
  ]);
  world.geo = { land, isobaths, places };
  world.land = buildLandIndex(land);
  return world.geo;
}

/** El índice de dySWA Scope: solo lo que se usa aquí. */
interface Index {
  layers: { cur?: Record<string, { f: string }> };
}

/** La corriente de hoy es un adorno útil: si dySWA Scope no está, la web funciona igual. */
export async function loadToday(): Promise<void> {
  const base = new URL(`${DYSWA}data/`, location.origin);
  const files = (await json<Index>(new URL('manifest.json', base), { cache: 'no-cache' })).layers.cur ?? {};
  const last = Object.keys(files).sort().at(-1);
  if (last) world.today = { ...decodeField(await pull(new URL(files[last].f, base))), day: last };
}
