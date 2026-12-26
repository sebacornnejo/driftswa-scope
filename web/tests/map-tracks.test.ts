import { describe, expect, it } from 'vitest';
import type { Clock, Tracks } from '../src/contract';
import { spanOf, whereIs } from '../src/map/clock';
import { mercX, mercY } from '../src/map/geodesy';
import { nearest, type Layered } from '../src/map/pick';
import { BLOCK, placeAt, weave, WIDTH } from '../src/map/strands';

const HOUR = 3600e3;
const ORIGIN: [number, number] = [mercX(-56), mercY(-46)];

/** Derivadores que van hacia el este a 0,02° por instante, cada uno en su latitud. */
function straight(n: number, nt: number, extra: Partial<Tracks> = {}): Tracks {
  const lon = new Float32Array(n * nt);
  const lat = new Float32Array(n * nt);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < nt; k++) {
      lon[i * nt + k] = -60 + 0.02 * k;
      lat[i * nt + k] = -45 - i;
    }
  }
  return { id: 'a', n, nt, lon, lat, end: new Uint16Array(n).fill(nt - 1), why: new Uint8Array(n), point: new Uint8Array(n), ...extra };
}

const at = (lon: number, lat: number): [number, number] => [mercX(lon) - ORIGIN[0], mercY(lat) - ORIGIN[1]];

describe('preparación de las trayectorias', () => {
  it('pone primero el derivador central de cada punto y agrupa el resto', () => {
    const s = weave(straight(6, 5, { point: Uint8Array.from([0, 0, 1, 1, 0, 1]) }), ORIGIN);
    expect([...s.order]).toEqual([0, 2, 1, 4, 3, 5]);
    expect(s.leads).toBe(2);
    expect(s.groups.map(({ first, count }) => [first, count])).toEqual([[0, 2], [2, 2], [4, 2]]);
  });

  it('completa renglones enteros de la textura', () => {
    const s = weave(straight(40, 121), ORIGIN);
    expect(s.xy.length % (2 * WIDTH)).toBe(0);
    expect(s.xy.length).toBeGreaterThanOrEqual(2 * 40 * 121);
  });

  it('después del final repite la última posición aunque el dato diga otra cosa', () => {
    const s = weave(straight(1, 10, { end: Uint16Array.from([4]), why: Uint8Array.from([1]) }), ORIGIN);
    expect(placeAt(s, 0, 9)).toEqual(placeAt(s, 0, 4));
    expect([...s.info.slice(0, 3)]).toEqual([4, 1, 0]);
    expect(s.groups[0].box[2]).toBeCloseTo(mercX(-59.92) - ORIGIN[0], 7);
  });

  it('interpola entre instantes', () => {
    const s = weave(straight(1, 10), ORIGIN);
    expect(placeAt(s, 0, 2.5)[0]).toBeCloseTo(at(-59.95, -45)[0], 7);
    expect(placeAt(s, 0, 9)[0]).toBeCloseTo(at(-59.82, -45)[0], 7);
  });
});

describe('reloj', () => {
  const run = { t0: Date.UTC(2026, 11, 20), dt: HOUR };
  const back = { t0: Date.UTC(2026, 11, 26), dt: -HOUR };
  const date = (t: number, tail = 6): Clock => ({ kind: 'date', at: t, tail });

  it('sin animar se ve todo y cada derivador está en su final', () => {
    const s = spanOf(run, 25, { kind: 'all' })!;
    expect([s.lo, s.hi, s.head]).toEqual([0, 24, null]);
    expect(whereIs(s, 13)).toBe(13);
  });

  it('por fecha aparece recién a la hora de salida', () => {
    expect(spanOf(run, 25, date(run.t0 - 1))).toBeNull();
    expect(spanOf(run, 25, date(run.t0))).toMatchObject({ lo: 0, hi: 0, head: 0 });
    expect(spanOf(run, 25, date(run.t0 + 10.5 * HOUR))).toMatchObject({ lo: 4.5, hi: 10.5 });
  });

  it('después de llegar queda el punto y la estela se termina de borrar', () => {
    const near = spanOf(run, 25, date(run.t0 + 27 * HOUR))!;
    expect([near.lo, near.hi]).toEqual([21, 24]);
    const later = spanOf(run, 25, date(run.t0 + 60 * HOUR))!;
    expect(later.lo).toBeGreaterThan(later.hi);
    expect(whereIs(later, 24)).toBe(24);
    expect(whereIs(later, 7)).toBe(7);
  });

  it('hacia atrás, por fecha recorre el camino al revés y la estela queda del lado del pasado', () => {
    expect(spanOf(back, 25, date(back.t0 - 24.5 * HOUR))).toBeNull();
    const s = spanOf(back, 25, date(back.t0 - 10 * HOUR))!;
    expect(s).toMatchObject({ lo: 10, hi: 16, head: 10, rewind: true });
    expect(whereIs(s, 24)).toBe(10);
    expect(whereIs(s, 8)).toBeNull();
    expect(whereIs(spanOf(back, 25, date(back.t0 + HOUR))!, 24)).toBe(0);
  });

  it('por edad, hacia atrás avanza desde la salida', () => {
    expect(spanOf(back, 25, { kind: 'age', at: 5, tail: 2 })).toMatchObject({ lo: 3, hi: 5, rewind: false });
    expect(spanOf({ t0: 0, dt: 3 * HOUR }, 25, { kind: 'age', at: 6, tail: Infinity })).toMatchObject({ lo: 0, hi: 2 });
    expect(spanOf(run, 25, { kind: 'age', at: -0.1, tail: 2 })).toBeNull();
  });
});

describe('búsqueda de la trayectoria tocada', () => {
  const layered = (t: Tracks, clock: Clock = { kind: 'all' }): Layered => ({ strands: weave(t, ORIGIN), span: spanOf({ t0: 0, dt: HOUR }, t.nt, clock) });
  const reach = 0.1 / 360;

  it('devuelve el derivador y el instante guardado más cercano', () => {
    const runs = [layered(straight(3, 121))];
    expect(nearest(runs, ...at(-59.004, -46.03), reach, 0, false)).toEqual({ run: 0, row: 1, k: 50 });
    expect(nearest(runs, ...at(-59, -45.5), reach, 0, false)).toBeNull();
  });

  it('no encuentra lo que el reloj todavía no muestra', () => {
    const t = straight(1, 121);
    const seen = [layered(t, { kind: 'age', at: 40, tail: 10 })];
    expect(nearest(seen, ...at(-59.3, -45), reach, 0, false)).toMatchObject({ k: 35 });
    expect(nearest(seen, ...at(-58.8, -45), reach, 0, false)).toBeNull();
    expect(nearest(seen, ...at(-59.8, -45), reach, 0, false)).toBeNull();
    const arrived = [layered(t, { kind: 'age', at: 400, tail: 10 })];
    expect(nearest(arrived, ...at(-57.6, -45), reach, 0, false)).toMatchObject({ k: 120 });
  });

  it('no encuentra nada más allá del final', () => {
    const runs = [layered(straight(1, 121, { end: Uint16Array.from([BLOCK + 3]) }))];
    expect(nearest(runs, ...at(-59, -45), reach, 0, false)).toBeNull();
    expect(nearest(runs, ...at(-59.62, -45), reach, 0, false)).toMatchObject({ k: BLOCK + 3 });
  });

  it('respeta la vista de solo centrales y prefiere lo que está encima', () => {
    const runs = [layered(straight(3, 30)), layered(straight(3, 30))];
    expect(nearest(runs, ...at(-59.8, -46), reach, 0, true)).toBeNull();
    expect(nearest(runs, ...at(-59.8, -45), reach, 0, true)).toMatchObject({ run: 1, row: 0, k: 10 });
  });

  it('un derivador le gana a los trayectos que pasan cerca de él', () => {
    const t = straight(2, 30);
    t.lat.fill(-45.01, 30);
    t.end[1] = 10;
    const runs = [layered(t)];
    const spot = at(-59.8, -45.004);
    expect(nearest(runs, ...spot, reach, 0, false)).toMatchObject({ row: 0 });
    expect(nearest(runs, ...spot, reach, reach / 2, false)).toMatchObject({ row: 1, k: 10 });
  });

  it('coincide con medir contra todos los tramos', () => {
    let seed = 3;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const [n, nt] = [60, 121];
    const t = straight(n, nt);
    for (let i = 0; i < n; i++) {
      let [lon, lat] = [-60 + 6 * random(), -48 + 5 * random()];
      for (let k = 0; k < nt; k++) {
        t.lon[i * nt + k] = lon += 0.05 * (random() - 0.4);
        t.lat[i * nt + k] = lat += 0.05 * (random() - 0.5);
      }
    }
    const runs = [layered(t)];
    const s = runs[0].strands;
    for (let q = 0; q < 200; q++) {
      const [x, y] = at(-60 + 8 * random(), -48 + 5 * random());
      let best = reach;
      let row = -1;
      for (let r = 0; r < n; r++) {
        for (let k = 0; k < nt - 1; k++) {
          const [ax, ay] = placeAt(s, r, k);
          const [bx, by] = placeAt(s, r, k + 1);
          const f = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2 || 1)));
          const d = Math.hypot(ax + f * (bx - ax) - x, ay + f * (by - ay) - y);
          if (d < best) [best, row] = [d, r];
        }
      }
      expect(nearest(runs, x, y, reach, 0, false)?.row ?? -1).toBe(row);
    }
  });
});
