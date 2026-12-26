import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Spec, Status } from '../src/contract';
import { rules } from '../src/lib/rules';
import { expandRuns, totals } from '../src/lib/runs';
import { check } from '../src/lib/validate';

const cases = JSON.parse(readFileSync(resolve(__dirname, '../../tests/casos_corridas.json'), 'utf8')) as { spec: Spec; runs: string[] }[];

const now = Date.parse('2026-12-26T12:30:00Z');
const status: Status = {
  v: 1,
  seen: '2026-12-26T12:00:00Z',
  sources: {
    duacs: { first: '2026-12-01T00:00:00Z', last: '2026-12-25T00:00:00Z' },
    globcurrent: { first: '2026-12-01T00:00:00Z', last: '2026-12-24T00:00:00Z' },
    glorys: { first: '2026-12-20T00:00:00Z', last: '2027-01-04T00:00:00Z' },
  },
  notices: [],
  limits: rules.limits,
  active: 0,
  today: 0,
  nextFree: null,
};

const past: Spec = {
  v: 1,
  mode: 'past',
  points: [{ lon: -57.5, lat: -38.2, n: 10 }],
  radius: 5,
  diffusion: 10,
  noise: 0.1,
  back: [24, 72],
  sense: 1,
  start: null,
  hours: 0,
  sources: ['duacs', 'globcurrent'],
  ekman: false,
  tide: false,
  stokes: false,
  bodies: ['w0'],
  models: ['opendrift'],
};
const forecast: Spec = { ...past, mode: 'forecast', back: [], start: '2026-12-27T06:00:00Z', hours: 72, sources: ['glorys'] };

const codes = (spec: Spec, name = 'prueba', st: Status | null = status) => check(name, spec, st, now).map((p) => p.code);

describe('corridas', () => {
  it('siguen los casos compartidos con el servidor', () => {
    expect(cases.length).toBeGreaterThanOrEqual(12);
    for (const c of cases) expect(expandRuns(c.spec).map((r) => r.id)).toEqual(c.runs);
  });

  it('totales', () => expect(totals(past)).toEqual({ drifters: 10, runs: 4, tracks: 40 }));
});

describe('validación', () => {
  it('pedidos correctos', () => {
    expect(codes(past)).toEqual([]);
    expect(codes(forecast)).toEqual([]);
    expect(codes(forecast, 'x', null)).toEqual([]);
  });

  it('nombre y puntos', () => {
    expect(codes(past, '   ')).toEqual(['name']);
    expect(codes(past, 'a'.repeat(61))).toEqual(['name']);
    expect(codes(past, 'a\u0007b')).toEqual(['name']);
    expect(codes(past, `  ${'a'.repeat(60)}  `)).toEqual([]);
    expect(codes({ ...past, points: [] })).toEqual(['noPoints']);
    expect(check('x', { ...past, points: [{ lon: -20, lat: -38, n: 51 }] }, status, now)).toEqual([
      { code: 'outside', at: 0 },
      { code: 'perPoint', at: 0, max: 50 },
    ]);
  });

  it('límites de tamaño', () => {
    const points = Array.from({ length: 21 }, () => ({ lon: -57, lat: -40, n: 50 }));
    expect(codes({ ...past, points, back: [24, 48, 72, 120, 240, 360], models: ['opendrift', 'parcels'], bodies: ['w0', 'w15'] })).toEqual([
      'tooManyPoints',
      'perRun',
      'tooManyRuns',
      'tooManyTracks',
    ]);
    expect(codes({ ...past, sources: ['duacs'], bodies: ['w15'] })).toEqual(['noRuns']);
  });

  it('dispersión', () => {
    expect(codes({ ...past, noise: 0.21 })).toEqual(['noise']);
    expect(codes({ ...past, diffusion: 101 })).toEqual(['diffusion']);
  });

  it('pasado', () => {
    expect(codes({ ...past, back: [] })).toEqual(['noBack']);
    expect(codes({ ...past, back: [24, 24] })).toEqual(['back']);
    expect(codes({ ...past, sources: ['glorys'] })).toEqual(['sources', 'noRuns']);
    const short = { ...status, sources: { duacs: status.sources.duacs } };
    expect(check('x', past, short, now)).toEqual([{ code: 'noData', at: 1, max: 0 }]);
  });

  it('pronóstico', () => {
    expect(codes({ ...forecast, start: '2026-12-27T06:30:00Z' })).toEqual(['start']);
    expect(codes({ ...forecast, start: '2026-12-23T12:00:00Z' })).toEqual([]);
    expect(codes({ ...forecast, start: '2026-12-23T11:00:00Z' })).toEqual(['startEarly']);
    expect(codes({ ...forecast, start: '2027-01-03T06:00:00Z', hours: 24 })).toEqual(['startLate']);
    expect(check('x', { ...forecast, start: '2027-01-02T00:00:00Z' }, status, now)).toEqual([{ code: 'beyond', max: 48 }]);
    expect(codes({ ...forecast, hours: 30, back: [24], sense: -1 })).toEqual(['spec', 'sense', 'hours']);
  });

  it('cupos del buzón', () => expect(codes(past, 'x', { ...status, active: 40, today: 60 })).toEqual(['full', 'daily']));
});
