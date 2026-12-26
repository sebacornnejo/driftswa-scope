import type { LngLat } from '../contract';

const RAD = Math.PI / 180;
/** km */
export const EARTH = 6371.0088;

export const mercX = (lon: number): number => (lon + 180) / 360;
export const mercY = (lat: number): number => 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2)) / (2 * Math.PI);
export const latOf = (y: number): number => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / RAD;

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export function circle([lon, lat]: LngLat, meters: number): LngLat[] {
  const d = meters / 1000 / EARTH;
  const ring: LngLat[] = [];
  for (let i = 0; i <= 72; i++) {
    const az = (i / 72) * 2 * Math.PI;
    const la = Math.asin(Math.sin(lat * RAD) * Math.cos(d) + Math.cos(lat * RAD) * Math.sin(d) * Math.cos(az));
    const lo = lon * RAD + Math.atan2(Math.sin(az) * Math.sin(d) * Math.cos(lat * RAD), Math.cos(d) - Math.sin(lat * RAD) * Math.sin(la));
    ring.push([lo / RAD, la / RAD]);
  }
  return ring;
}

type Box = [west: number, south: number, east: number, north: number];

/** Partes de una línea que quedan dentro de un rectángulo. */
export function clipLine(line: LngLat[], [west, south, east, north]: Box): LngLat[][] {
  const parts: LngLat[][] = [];
  let open: LngLat[] | null = null;
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    let from = 0;
    let to = 1;
    for (const [axis, low, high] of [[0, west, east], [1, south, north]] as const) {
      const d = b[axis] - a[axis];
      if (!d) {
        if (a[axis] < low || a[axis] > high) to = -1;
        continue;
      }
      const [s, t] = [(low - a[axis]) / d, (high - a[axis]) / d];
      from = Math.max(from, Math.min(s, t));
      to = Math.min(to, Math.max(s, t));
    }
    if (from > to) {
      open = null;
      continue;
    }
    if (!open || from > 0) parts.push((open = [between(a, b, from)]));
    open.push(between(a, b, to));
    if (to < 1) open = null;
  }
  return parts;
}

const between = (a: LngLat, b: LngLat, t: number): LngLat => (t <= 0 ? a : t >= 1 ? b : [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
