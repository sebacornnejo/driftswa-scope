import { gunzipSync, strFromU8 } from 'fflate';
import type { Field, Summary, Tracks } from '../contract';
import { decodeField } from '../data/codec';

export class ResultError extends Error {}

const fail = (what: string): never => {
  throw new ResultError(what);
};

function unzip(raw: Uint8Array, part: string): Uint8Array {
  try {
    return gunzipSync(raw);
  } catch {
    return fail(`${part}: archivo truncado o dañado`);
  }
}

function json(bytes: Uint8Array, part: string): unknown {
  try {
    return JSON.parse(strFromU8(bytes));
  } catch {
    return fail(`${part}: cabecera ilegible`);
  }
}

export function decodeSummary(raw: Uint8Array): Summary {
  const s = json(unzip(raw, 'summary'), 'summary') as Summary | null;
  if (!s || s.v !== 1 || !Array.isArray(s.runs) || !s.spec) fail('summary: formato desconocido');
  return s as Summary;
}

interface Header {
  v: number;
  q: number;
  runs: { id: string; nt: number; n: number }[];
}

/** Deshace las diferencias segundas de una coordenada: bytes bajos de todos y después los altos. */
function unroll(b: Uint8Array, at: number, origin: DataView, n: number, nt: number, q: number, out: Float32Array): void {
  const steps = nt - 1;
  let low = at;
  let high = at + n * steps;
  for (let i = 0, j = 0; i < n; i++) {
    let p = origin.getInt32(4 * i, true);
    let d = 0;
    out[j++] = p / q;
    for (let k = 0; k < steps; k++) {
      d = ((d + (b[low++] | (b[high++] << 8))) << 16) >> 16;
      p += d;
      out[j++] = p / q;
    }
  }
}

export function decodeTracks(raw: Uint8Array): Map<string, Tracks> {
  const b = unzip(raw, 'tracks');
  if (b.length < 4) fail('tracks: archivo truncado');
  const size = new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true);
  if (4 + size > b.length) fail('tracks: cabecera truncada');
  const head = json(b.subarray(4, 4 + size), 'tracks') as Header | null;
  if (!head || head.v !== 1 || !(head.q > 0) || !Array.isArray(head.runs)) fail('tracks: formato desconocido');
  const { q, runs } = head as Header;
  const out = new Map<string, Tracks>();
  let at = 4 + size;
  for (const { id, nt, n } of runs) {
    if (!(Number.isInteger(nt) && nt >= 1 && Number.isInteger(n) && n >= 0)) fail(`tracks: dimensiones inválidas en ${id}`);
    const half = 2 * n * (nt - 1);
    if (at + 12 * n + 2 * half > b.length) fail(`tracks: archivo truncado en ${id}`);
    const view = (from: number, bytes: number) => new DataView(b.buffer, b.byteOffset + from, bytes);
    const lon0 = view(at, 4 * n);
    const lat0 = view(at + 4 * n, 4 * n);
    const ends = view(at + 8 * n, 2 * n);
    const end = new Uint16Array(n);
    for (let i = 0; i < n; i++) {
      end[i] = ends.getUint16(2 * i, true);
      if (end[i] >= nt) fail(`tracks: último instante fuera de rango en ${id}`);
    }
    const why = b.slice(at + 10 * n, at + 11 * n);
    const point = b.slice(at + 11 * n, at + 12 * n);
    at += 12 * n;
    const lon = new Float32Array(n * nt);
    const lat = new Float32Array(n * nt);
    unroll(b, at, lon0, n, nt, q, lon);
    unroll(b, at + half, lat0, n, nt, q, lat);
    at += 2 * half;
    out.set(id, { id, nt, n, lon, lat, end, why, point });
  }
  if (at !== b.length) fail('tracks: sobran datos');
  return out;
}

export function decodeFields(raw: Uint8Array): Field[] {
  const b = unzip(raw, 'fields');
  if (b.length < 4) fail('fields: archivo truncado');
  const view = new DataView(b.buffer, b.byteOffset, b.length);
  const count = view.getUint32(0, true);
  let at = 4 + 4 * count;
  if (at > b.length) fail('fields: tabla truncada');
  const out: Field[] = [];
  for (let i = 0; i < count; i++) {
    const size = view.getUint32(4 + 4 * i, true);
    if (at + size > b.length) fail('fields: archivo truncado');
    try {
      out.push(decodeField(b.subarray(at, at + size)));
    } catch {
      fail(`fields: el campo ${i} está dañado`);
    }
    at += size;
  }
  if (at !== b.length) fail('fields: sobran datos');
  return out;
}

/**
 * Trayectorias de los derivadores centrales, sacadas del resumen. Un derivador por punto.
 * Cada lista viene cortada en el último instante válido.
 */
export function leadTracks(s: Summary): Map<string, Tracks> {
  const out = new Map<string, Tracks>();
  for (const run of s.runs) {
    if (!run.ok) continue;
    const n = run.lead.length;
    const { id, nt } = run;
    const t: Tracks = {
      id,
      nt,
      n,
      lon: new Float32Array(n * nt),
      lat: new Float32Array(n * nt),
      end: new Uint16Array(n),
      why: new Uint8Array(n),
      point: new Uint8Array(n),
    };
    run.lead.forEach((d, i) => {
      const len = Math.min(nt, d.length >> 1);
      let x = 0;
      let y = 0;
      for (let k = 0; k < nt; k++) {
        if (k < len) {
          x += d[2 * k];
          y += d[2 * k + 1];
        }
        t.lon[i * nt + k] = x / 10_000;
        t.lat[i * nt + k] = y / 10_000;
      }
      t.end[i] = Math.max(0, len - 1);
      t.why[i] = run.leadWhy[i];
      t.point[i] = i;
    });
    out.set(id, t);
  }
  return out;
}

const RAD = Math.PI / 180;
const EARTH = 6_371_000;

/** En el instante 0 devuelve la del primer tramo; después de `end`, 0. */
export function speedAt(t: Tracks, dtMs: number, i: number, k: number): number {
  const b = Math.max(1, k);
  if (b >= t.nt || b > t.end[i] || !dtMs) return 0;
  const j = i * t.nt + b;
  const x = (t.lon[j] - t.lon[j - 1]) * RAD * Math.cos(((t.lat[j] + t.lat[j - 1]) / 2) * RAD);
  const y = (t.lat[j] - t.lat[j - 1]) * RAD;
  return (Math.hypot(x, y) * EARTH * 1000) / Math.abs(dtMs);
}
