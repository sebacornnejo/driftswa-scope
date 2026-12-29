import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunSummary, Summary, Tracks } from '../src/contract';
import { fileName, toCsv, toNetcdf } from '../src/lib/export';
import * as mine from '../src/lib/mine';

const run = { id: 'opendrift.globcurrent.w15.24', model: 'opendrift', source: 'globcurrent', body: 'w15', hours: 24, start: '2026-12-25T00:00:00Z', sense: -1, step: 3600, nt: 3, n: 2 } as RunSummary;
const summary = {
  v: 1,
  id: 'j1',
  name: 'Ñandú, prueba "1"',
  spec: { mode: 'past', sense: -1, ekman: true, tide: false, stokes: true, radius: 5, diffusion: 10, noise: 0.1 },
  generated: '2026-12-26T10:00:00Z',
  through: { globcurrent: '2026-12-25T00:00:00Z' },
  versions: { opendrift: '1.14' },
  runs: [run],
} as unknown as Summary;
const tracks: Tracks = {
  id: run.id,
  nt: 3,
  n: 2,
  lon: new Float32Array([-57, -57.1, -57.2, -58, -58.1, -58.1]),
  lat: new Float32Array([-38, -38, -38, -39, -39, -39]),
  end: new Uint16Array([2, 1]),
  why: new Uint8Array([0, 1]),
  point: new Uint8Array([0, 1]),
};

describe('exportación', () => {
  it('CSV sin los instantes posteriores a end', () => {
    const lines = new TextDecoder().decode(toCsv(summary, [{ run, tracks }])).trimEnd().split('\n');
    const rows = lines.filter((l) => !l.startsWith('#'));
    expect(lines.join('\n')).toContain('components=base+ekman,');
    expect(lines.join('\n')).toContain('Generated using E.U. Copernicus Marine Service Information');
    expect(lines.join('\n')).toContain('current_error_m_s: 0.1');
    expect(rows).toHaveLength(1 + 3 + 2);
    expect(rows[2]).toMatch(/^opendrift\.globcurrent\.w15\.24,opendrift,globcurrent,w15,1,1,2026-12-24T23:00:00Z,1,-57\.1000,-38\.0000,2\.4\d\d,active,backward$/);
    expect(rows[5]).toMatch(/,2,2,2026-12-24T23:00:00Z,1,.*,stranded,backward$/);
  });

  it('el sentido va en el nombre, la cabecera y cada fila, y el tiempo lo sigue', () => {
    const cases = [[-1, 'backward', '2026-12-24T23:00:00Z'], [1, 'forward', '2026-12-25T01:00:00Z']] as const;
    for (const [sense, word, second] of cases) {
      const s = { ...summary, spec: { ...summary.spec, sense } } as Summary;
      const lines = new TextDecoder().decode(toCsv(s, [{ run: { ...run, sense }, tracks }])).trimEnd().split('\n');
      const rows = lines.filter((l) => !l.startsWith('#'));
      expect(lines.join('\n')).toContain(`direction=${word}`);
      expect(rows[0]).toMatch(/,status,direction$/);
      expect(rows.slice(1).every((l) => l.endsWith(`,${word}`))).toBe(true);
      expect(rows[2]).toContain(second);
      expect(fileName(s, 'csv')).toBe(`driftswa_Nandu-prueba-1_${word}_j1.csv`);
    }
  });

  it('nombre de archivo', () => {
    expect(fileName(summary, 'csv')).toBe('driftswa_Nandu-prueba-1_backward_j1.csv');
    expect(fileName(summary, 'nc', run)).toBe(`driftswa_Nandu-prueba-1_backward_j1_${run.id}.nc`);
  });

  const python = join(homedir(), 'miniconda3/envs/spasso/bin/python');
  it.skipIf(!existsSync(python))('NetCDF legible con netCDF4 y xarray', () => {
    const dir = mkdtempSync(join(tmpdir(), 'driftswa-'));
    const file = join(dir, 'a.nc');
    writeFileSync(file, toNetcdf(summary, run, tracks));
    const script = `
import sys, json, netCDF4, xarray
with netCDF4.Dataset(sys.argv[1]) as d:
    a = dict(model=d.data_model, type=d.featureType, name=d.request_name, hours=float(d.duration_hours), lon=d['lon'][:].tolist(),
             time=d['time'][:].tolist(), status=d['drifter_status'][:].tolist(), point=d['release_point'][:].tolist(), flags=d['drifter_status'].flag_values.tolist(), error=float(d.current_error_m_s))
x = xarray.open_dataset(sys.argv[1])
a.update(obs=x.sizes['obs'], first=str(x['time'].values[0, 0])[:19], coords=sorted(x.coords), nans=int(x['speed'].isnull().sum()))
print(json.dumps(a))`;
    const got = JSON.parse(execFileSync(python, ['-I', '-c', script, file]).toString());
    rmSync(dir, { recursive: true });
    expect(got).toMatchObject({ model: 'NETCDF3_CLASSIC', type: 'trajectory', name: summary.name, hours: 24, status: [0, 1], point: [1, 2], flags: [0, 1, 2], error: 0.1 });
    expect(got).toMatchObject({ obs: 3, first: '2026-12-25T00:00:00', nans: 1 });
    expect(got.coords).toEqual(['lat', 'lon', 'time', 'trajectory']);
    expect(got.lon[1][2]).toBeNull();
    expect(got.time[0][1] - got.time[0][0]).toBe(-3600);
  }, 60_000);
});

describe('pedidos propios', () => {
  afterEach(() => vi.unstubAllGlobals());
  const entry = (id: string) => ({ id, name: id, secret: 's', created: '2026-12-26T00:00:00Z' });
  const store = (full = false) => {
    const map = new Map<string, string>();
    return {
      map,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (full) throw new Error('QuotaExceededError');
        map.set(k, v);
      },
      removeItem: (k: string) => void map.delete(k),
    };
  };

  it('guarda, ordena y borra; la contraseña no pasa a localStorage', () => {
    const local = store();
    const session = store();
    vi.stubGlobal('localStorage', local);
    vi.stubGlobal('sessionStorage', session);
    mine.add(entry('a'));
    mine.add(entry('b'));
    mine.pass.set('a', 'clave');
    expect(mine.list().map((m) => m.id)).toEqual(['b', 'a']);
    expect([...local.map.values()].join()).not.toContain('clave');
    expect(mine.pass.get('a')).toBe('clave');
    mine.remove('a');
    expect(mine.list().map((m) => m.id)).toEqual(['b']);
    expect(mine.pass.get('a')).toBeNull();
    local.map.set('driftswa-mine', '{roto');
    expect(mine.list()).toEqual([]);
  });

  it('sin almacenamiento o lleno sigue andando en memoria', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(mine.list()).toEqual([]);
    mine.draft.set({ n: 1 });
    expect(mine.draft.get()).toEqual({ n: 1 });
    vi.stubGlobal('localStorage', store(true));
    mine.add(entry('c'));
    expect(mine.list().map((m) => m.id)).toEqual(['c']);
  });
});
