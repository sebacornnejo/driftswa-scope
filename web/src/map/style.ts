import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from 'maplibre-gl';
import type { LngLat } from '../contract';
import { mercX, mercY } from './geodesy';

export type Region = [west: number, south: number, east: number, north: number];

const SEA = '#15151d';
const LAND = '#060608';

export const empty = (): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: [] });

const get = (name: string): ExpressionSpecification => ['get', name];
const kind = (name: string): ExpressionSpecification => ['==', get('kind'), name];
const zoomed = (...stops: (number | ExpressionSpecification)[]): ExpressionSpecification =>
  ['interpolate', ['linear'], ['zoom'], ...stops] as ExpressionSpecification;

const rounded = { 'line-join': 'round', 'line-cap': 'round' } as const;

const layers: LayerSpecification[] = [
  { id: 'sea', type: 'background', paint: { 'background-color': SEA } },
  // Aquí van las estelas de corriente.
  { id: 'land', type: 'fill', source: 'land', paint: { 'fill-color': LAND } },
  {
    id: 'coast', type: 'line', source: 'land', layout: rounded,
    paint: { 'line-color': '#e6e9f5', 'line-opacity': 0.85, 'line-width': zoomed(3, 0.5, 6, 0.9, 10, 1.4) },
  },
  {
    id: 'graticule', type: 'line', source: 'graticule',
    paint: { 'line-color': '#ffffff', 'line-opacity': 0.16, 'line-width': 1 },
  },
  {
    id: 'isobath-casing', type: 'line', source: 'isobaths', layout: rounded,
    paint: {
      'line-color': '#000000',
      'line-opacity': ['match', get('depth'), 200, 0.6, 0.38],
      'line-width': zoomed(3, ['match', get('depth'), 200, 2.4, 1.4], 8, ['match', get('depth'), 200, 4.4, 2.8]),
    },
  },
  {
    id: 'isobath-1000', type: 'line', source: 'isobaths', layout: rounded, filter: ['==', get('depth'), 1000],
    paint: { 'line-color': '#dfe3f2', 'line-opacity': 0.7, 'line-width': zoomed(3, 0.6, 8, 1.1) },
  },
  {
    id: 'isobath-200', type: 'line', source: 'isobaths', layout: rounded, filter: ['==', get('depth'), 200],
    paint: { 'line-color': '#ffffff', 'line-width': zoomed(3, 1.1, 8, 2.2) },
  },
  // Un velo apenas perceptible sobre lo que queda fuera de la región, que tiene costa pero no datos.
  { id: 'outside', type: 'fill', source: 'frame', filter: kind('outside'), paint: { 'fill-color': '#000000', 'fill-opacity': 0.42, 'fill-antialias': false } },
  { id: 'frame', type: 'line', source: 'frame', filter: kind('frame'), paint: { 'line-color': '#ffffff', 'line-width': 1, 'line-opacity': 0.13 } },

  // Aquí van las trayectorias, por encima de todo menos de los rótulos.
  { id: 'accuracy-fill', type: 'fill', source: 'accuracy', paint: { 'fill-color': '#ffffff', 'fill-opacity': 0.12 } },
  { id: 'accuracy-line', type: 'line', source: 'accuracy', paint: { 'line-color': '#ffffff', 'line-width': 1.2, 'line-opacity': 0.8 } },

  // Se ubican de la última a la primera: los nombres de lugar ganan su espacio antes que las isobatas.
  {
    id: 'isobath-label', type: 'symbol', source: 'isobaths', minzoom: 5.4,
    filter: ['any', ['==', get('depth'), 200], ['>=', ['zoom'], 7]],
    layout: {
      'symbol-placement': 'line', 'symbol-spacing': 420, 'icon-image': get('icon'),
      'icon-rotation-alignment': 'map', 'icon-keep-upright': true, 'icon-padding': 12,
      'symbol-sort-key': get('depth'),
    },
  },
  {
    id: 'places', type: 'symbol', source: 'places',
    filter: ['any', ['==', get('rank'), 1], ['all', ['==', get('rank'), 2], ['>=', ['zoom'], 5]], ['>=', ['zoom'], 6.5]],
    layout: {
      'icon-image': get('icon'), 'icon-anchor': get('anchor'), 'icon-offset': get('offset'), 'icon-padding': 4, 'symbol-sort-key': get('rank'),
    },
  },
];

export const OVERLAYS: Record<'isobaths' | 'graticule' | 'places', string[]> = {
  isobaths: ['isobath-casing', 'isobath-1000', 'isobath-200', 'isobath-label'],
  graticule: ['graticule'],
  places: ['places'],
};

export function baseStyle([west, south, east, north]: Region): StyleSpecification {
  const ring: LngLat[] = [[west, south], [east, south], [east, north], [west, north], [west, south]];
  const world: LngLat[] = [[-179.9, -85], [179.9, -85], [179.9, 85], [-179.9, 85], [-179.9, -85]];
  const frame: GeoJSON.FeatureCollection = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { kind: 'outside' }, geometry: { type: 'Polygon', coordinates: [world, ring] } },
      { type: 'Feature', properties: { kind: 'frame' }, geometry: { type: 'LineString', coordinates: ring } },
    ],
  };
  const source = (data = empty(), extra = {}) => ({ type: 'geojson' as const, data, ...extra });
  return {
    version: 8,
    center: [(west + east) / 2, latitudeMiddle(south, north)],
    sources: {
      land: source(empty(), { tolerance: 0.3 }),
      isobaths: source(),
      graticule: source(),
      frame: source(frame),
      accuracy: source(),
      places: source(),
    },
    layers,
  };
}

const latitudeMiddle = (south: number, north: number): number => {
  const y = (mercY(south) + mercY(north)) / 2;
  return (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
};

export const spanOf = ([west, south, east, north]: Region): { width: number; height: number } => ({
  width: mercX(east) - mercX(west),
  height: mercY(south) - mercY(north),
});
