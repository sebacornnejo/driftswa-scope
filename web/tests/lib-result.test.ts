import { gzipSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { RunSummary, Summary } from '../src/contract';
import { decodeFields, decodeSummary, decodeTracks, leadTracks, speedAt } from '../src/lib/result';

interface Path {
  /** posiciones enteras en 1/q grados, una por instante */
  lon: number[];
  lat: number[];
  end: number;
  why: number;
  point: number;
}

const join = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

const u32 = (x: number) => new Uint8Array(new Uint32Array([x]).buffer);

/** codificador de tracks según docs/contrato.md */
function encode(runs: { id: string; nt: number; paths: Path[] }[]): Uint8Array {
  const head = strToU8(JSON.stringify({ v: 1, q: 10000, runs: runs.map((r) => ({ id: r.id, nt: r.nt, n: r.paths.length })) }));
  const parts: Uint8Array[] = [u32(head.length), head];
  for (const { nt, paths } of runs) {
    const n = paths.length;
    const fixed = new DataView(new ArrayBuffer(12 * n));
    paths.forEach((p, i) => {
      fixed.setInt32(4 * i, p.lon[0], true);
      fixed.setInt32(4 * (n + i), p.lat[0], true);
      fixed.setUint16(8 * n + 2 * i, p.end, true);
      fixed.setUint8(10 * n + i, p.why);
      fixed.setUint8(11 * n + i, p.point);
    });
    parts.push(new Uint8Array(fixed.buffer));
    for (const key of ['lon', 'lat'] as const) {
      const e: number[] = [];
      for (const p of paths) {
        let d = 0;
        for (let k = 1; k < nt; k++) {
          const next = p[key][k] - p[key][k - 1];
          e.push((next - d) & 0xffff);
          d = next;
        }
      }
      parts.push(Uint8Array.from(e, (x) => x & 255), Uint8Array.from(e, (x) => x >> 8));
    }
  }
  return gzipSync(join(parts));
}

const path = (nt: number, seed: number, end = nt - 1): Path => {
  const lon = [-575000 + seed];
  const lat = [-382000 - seed];
  for (let k = 1; k < nt; k++) {
    lon.push(lon[k - 1] + (k <= end ? Math.round(400 * Math.sin(k / 7 + seed)) : 0));
    lat.push(lat[k - 1] + (k <= end ? Math.round(300 * Math.cos(k / 11 + seed)) : 0));
  }
  return { lon, lat, end, why: end < nt - 1 ? 1 : 0, point: seed % 3 };
};

describe('tracks', () => {
  const runs = [
    { id: 'a', nt: 50, paths: [path(50, 1), path(50, 2, 10), path(50, 3)] },
    { id: 'b', nt: 1, paths: [path(1, 4)] },
  ];

  it('ida y vuelta', () => {
    const got = decodeTracks(encode(runs));
    expect([...got.keys()]).toEqual(['a', 'b']);
    for (const r of runs) {
      const t = got.get(r.id)!;
      r.paths.forEach((p, i) => {
        expect([t.end[i], t.why[i], t.point[i]]).toEqual([p.end, p.why, p.point]);
        for (let k = 0; k < r.nt; k++) {
          expect(t.lon[i * r.nt + k]).toBeCloseTo(p.lon[k] / 10000, 4);
          expect(t.lat[i * r.nt + k]).toBeCloseTo(p.lat[k] / 10000, 4);
        }
      });
    }
  });

  it('rechaza archivos truncados o ajenos', () => {
    const raw = encode(runs);
    expect(() => decodeTracks(raw.subarray(0, raw.length - 12))).toThrow(/truncado|dañado/);
    expect(() => decodeTracks(new Uint8Array([1, 2, 3]))).toThrow(/tracks/);
    expect(() => decodeTracks(gzipSync(join([u32(500), strToU8('{}')])))).toThrow(/cabecera truncada/);
    const head = strToU8(JSON.stringify({ v: 1, q: 10000, runs: [{ id: 'z', nt: 100, n: 5 }] }));
    expect(() => decodeTracks(gzipSync(join([u32(head.length), head, new Uint8Array(40)])))).toThrow(/truncado en z/);
  });

  it('480 000 posiciones en menos de 100 ms', () => {
    const paths = Array.from({ length: 4000 }, (_, i) => path(120, i));
    const raw = encode([{ id: 'big', nt: 120, paths }]);
    // la mejor de tres, para no medir la carga de la máquina
    const times = [0, 1, 2].map(() => {
      const from = performance.now();
      decodeTracks(raw);
      return performance.now() - from;
    });
    expect(Math.min(...times)).toBeLessThan(100);
  });

  it('velocidad entre instantes', () => {
    const t = decodeTracks(encode([{ id: 'v', nt: 3, paths: [{ lon: [0, 0, 0], lat: [0, 1000, 1000], end: 1, why: 1, point: 0 }] }])).get('v')!;
    expect(speedAt(t, 3600_000, 0, 1)).toBeCloseTo(3.089, 2);
    expect(speedAt(t, -3600_000, 0, 0)).toBeCloseTo(3.089, 2);
    expect(speedAt(t, 3600_000, 0, 2)).toBe(0);
  });
});

describe('summary y fields', () => {
  it('lee el resumen y arma los derivadores centrales', () => {
    const run = { id: 'a', ok: true, nt: 3, lead: [[-575000, -382000, 10, -20, 30, 0], [-600000, -450000, 5, 5]], leadWhy: [0, 1] };
    const s = decodeSummary(gzipSync(strToU8(JSON.stringify({ v: 1, id: 'x', spec: {}, runs: [run as unknown as RunSummary] })))) as Summary;
    const t = leadTracks(s).get('a')!;
    expect([t.n, t.nt, [...t.end], [...t.why], [...t.point]]).toEqual([2, 3, [2, 1], [0, 1], [0, 1]]);
    expect(t.lon[2]).toBeCloseTo(-57.496, 4);
    expect(t.lat[5]).toBeCloseTo(-44.9995, 4);
    expect(() => decodeSummary(new Uint8Array(5))).toThrow(/summary/);
  });

  it('lee los campos', () => {
    const head = strToU8(JSON.stringify({ id: 'f', day: '2026-12-25', nx: 2, ny: 1, lon0: -60, lat0: -40, dlon: 1, dlat: -1, bands: [{ name: 'u', min: 0, max: 1, tf: 'lin' }] }));
    const block = gzipSync(join([u32(head.length), head, new Uint8Array([10, 5])]));
    const raw = gzipSync(join([u32(2), u32(block.length), u32(block.length), block, block]));
    const got = decodeFields(raw);
    expect(got).toHaveLength(2);
    expect([...got[1].bands[0].q]).toEqual([10, 15]);
    expect(() => decodeFields(gzipSync(join([u32(1), u32(999), block])))).toThrow(/truncado/);
  });
});
