import type { RunSummary, Summary, Tracks } from '../contract';
import { rules } from './rules';
import { speedAt } from './result';

const ATTRIBUTION = 'Generated using E.U. Copernicus Marine Service Information';
const LINKS = { opendrift: 'https://opendrift.github.io/', parcels: 'https://parcels-code.org/' };
const WHY = ['completed', 'stranded', 'left_domain'];
const PARTS = ['ekman', 'tide', 'stokes'] as const;

/** componentes que se sumaron a la corriente base de esa fuente */
const components = (s: Summary, run: RunSummary) =>
  ['base', ...PARTS.filter((p) => s.spec[p] && rules.parts[run.source].includes(p))].join('+');

const directionOf = (x: { sense: number }) => (x.sense < 0 ? 'backward' : 'forward');
const oneLine = (t: string) => t.replace(/\p{Cc}+/gu, ' ').trim();
const modelName = (s: Summary, run: RunSummary) => [run.model, s.versions[run.model]].filter(Boolean).join(' ');

export function toCsv(s: Summary, runs: { run: RunSummary; tracks: Tracks }[]): Uint8Array {
  const head = [
    `name: ${oneLine(s.name)}`,
    `request: ${s.id}`,
    `generated: ${s.generated}`,
    ...runs.map(
      ({ run }) =>
        `simulation ${run.id}: source=${run.source}, components=${components(s, run)}, model=${modelName(s, run)}, body=${run.body}, ` +
        `start=${run.start}, direction=${directionOf(run)}, data_through=${s.through[run.source] ?? 'unknown'}`,
    ),
    `radius_km: ${s.spec.radius}, diffusivity_m2_s: ${s.spec.diffusion}, current_error_m_s: ${s.spec.noise}`,
    ATTRIBUTION,
    `OpenDrift: ${LINKS.opendrift}`,
    `Parcels: ${LINKS.parcels}`,
  ].map((l) => `# ${l}\n`);
  const chunks = [head.join(''), 'simulation,model,source,body,release_point,drifter,time_utc,hours_since_release,lon,lat,speed_m_s,status,direction\n'];
  for (const { run, tracks: t } of runs) {
    const t0 = Date.parse(run.start);
    const dt = run.sense * run.step * 1000;
    // tiempos comunes a todos los derivadores
    const times = Array.from({ length: t.nt }, (_, k) => `${new Date(t0 + k * dt).toISOString().slice(0, 19)}Z,${+((k * run.step) / 3600).toFixed(4)}`);
    const way = directionOf(run);
    const prefix = `${run.id},${run.model},${run.source},${run.body},`;
    for (let i = 0; i < t.n; i++) {
      let rows = '';
      const who = `${prefix}${t.point[i] + 1},${i + 1},`;
      for (let k = 0; k <= t.end[i]; k++) {
        const j = i * t.nt + k;
        const status = k === t.end[i] ? WHY[t.why[i]] : 'active';
        rows += `${who}${times[k]},${t.lon[j].toFixed(4)},${t.lat[j].toFixed(4)},${speedAt(t, dt, i, k).toFixed(3)},${status},${way}\n`;
      }
      chunks.push(rows);
    }
  }
  return new TextEncoder().encode(chunks.join(''));
}

/* ---------------------------------------------------------------- NetCDF-3 */

type NcType = 'byte' | 'char' | 'int' | 'float' | 'double';
const CODE: Record<NcType, number> = { byte: 1, char: 2, int: 4, float: 5, double: 6 };
const SIZE: Record<NcType, number> = { byte: 1, char: 1, int: 4, float: 4, double: 8 };
/** valor de relleno por omisión de NetCDF para float y double */
const FILL = 9.969209968386869e36;

type Att = string | { type: Exclude<NcType, 'char'>; values: number[] };

interface Var {
  name: string;
  type: NcType;
  dims: number[];
  atts: Record<string, Att>;
  data: ArrayLike<number>;
}

const pad = (n: number) => (n + 3) & ~3;

function put(view: DataView, at: number, type: NcType, values: ArrayLike<number>): void {
  const size = SIZE[type];
  for (let i = 0; i < values.length; i++, at += size) {
    if (type === 'double') view.setFloat64(at, values[i]);
    else if (type === 'float') view.setFloat32(at, values[i]);
    else if (type === 'int') view.setInt32(at, values[i]);
    else view.setInt8(at, values[i]);
  }
}

/** Archivo NetCDF clásico sin dimensión ilimitada; con desplazamientos de 64 bits solo si no entra en 2 GiB. */
function netcdf(dims: [string, number][], atts: Record<string, Att>, vars: Var[]): Uint8Array {
  const utf8 = new TextEncoder();
  const sizes = vars.map((v) => pad(v.data.length * SIZE[v.type]));
  const total = sizes.reduce((a, b) => a + b, 0);
  const wide = total > 2 ** 31 - 2 ** 20;

  const header = (begins: number[]) => {
    const out: number[] = [];
    const int = (x: number) => out.push((x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255);
    const bytes = (b: Uint8Array) => {
      for (const x of b) out.push(x);
      while (out.length % 4) out.push(0);
    };
    const text = (t: string) => {
      const b = utf8.encode(t);
      int(b.length);
      bytes(b);
    };
    const list = (tag: number, n: number) => {
      int(n ? tag : 0);
      int(n);
    };
    const attributes = (a: Record<string, Att>) => {
      const all = Object.entries(a);
      list(0x0c, all.length);
      for (const [name, value] of all) {
        text(name);
        if (typeof value === 'string') {
          int(CODE.char);
          text(value);
        } else {
          int(CODE[value.type]);
          int(value.values.length);
          const b = new Uint8Array(value.values.length * SIZE[value.type]);
          put(new DataView(b.buffer), 0, value.type, value.values);
          bytes(b);
        }
      }
    };
    bytes(new Uint8Array([67, 68, 70, wide ? 2 : 1]));
    int(0);
    list(0x0a, dims.length);
    for (const [name, size] of dims) {
      text(name);
      int(size);
    }
    attributes(atts);
    list(0x0b, vars.length);
    vars.forEach((v, i) => {
      text(v.name);
      int(v.dims.length);
      v.dims.forEach(int);
      attributes(v.atts);
      int(CODE[v.type]);
      int(sizes[i]);
      if (wide) int(Math.floor(begins[i] / 2 ** 32));
      int(begins[i] % 2 ** 32);
    });
    return out;
  };

  // el largo de la cabecera no depende de los desplazamientos
  let at = header(vars.map(() => 0)).length;
  const begins = sizes.map((size) => {
    const here = at;
    at += size;
    return here;
  });
  const file = new Uint8Array(at);
  file.set(header(begins));
  const view = new DataView(file.buffer);
  vars.forEach((v, i) => put(view, begins[i], v.type, v.data));
  return file;
}

/** s debe traer la corrida; con un derivador o un instante como mínimo */
export function toNetcdf(s: Summary, run: RunSummary, tracks: Tracks): Uint8Array {
  const { n, nt, end } = tracks;
  const t0 = Date.parse(run.start) / 1000;
  const step = run.sense * run.step;
  const time = new Float64Array(n * nt).fill(FILL);
  const lon = new Float64Array(n * nt).fill(FILL);
  const lat = new Float64Array(n * nt).fill(FILL);
  const speed = new Float64Array(n * nt).fill(FILL);
  for (let i = 0; i < n; i++)
    for (let k = 0; k <= end[i]; k++) {
      const j = i * nt + k;
      time[j] = t0 + k * step;
      lon[j] = tracks.lon[j];
      lat[j] = tracks.lat[j];
      speed[j] = speedAt(tracks, step * 1000, i, k);
    }
  const fill = (type: 'float' | 'double'): Att => ({ type, values: [FILL] });
  const coordinates = 'time lat lon';
  const perObs = [0, 1];
  const vars: Var[] = [
    { name: 'trajectory', type: 'int', dims: [0], atts: { long_name: 'drifter number', cf_role: 'trajectory_id' }, data: Array.from({ length: n }, (_, i) => i + 1) },
    { name: 'release_point', type: 'int', dims: [0], atts: { long_name: 'release point number' }, data: Array.from(tracks.point, (p) => p + 1) },
    {
      name: 'drifter_status',
      type: 'byte',
      dims: [0],
      atts: { long_name: 'state at the last valid time', flag_values: { type: 'byte', values: [0, 1, 2] }, flag_meanings: WHY.join(' ') },
      data: tracks.why,
    },
    {
      name: 'time',
      type: 'double',
      dims: perObs,
      atts: { standard_name: 'time', units: 'seconds since 1970-01-01 00:00:00 UTC', calendar: 'standard', _FillValue: fill('double') },
      data: time,
    },
    { name: 'lon', type: 'float', dims: perObs, atts: { standard_name: 'longitude', units: 'degrees_east', _FillValue: fill('float') }, data: lon },
    { name: 'lat', type: 'float', dims: perObs, atts: { standard_name: 'latitude', units: 'degrees_north', _FillValue: fill('float') }, data: lat },
    { name: 'speed', type: 'float', dims: perObs, atts: { long_name: 'drifter speed', units: 'm s-1', coordinates, _FillValue: fill('float') }, data: speed },
  ];
  const num = (x: number): Att => ({ type: 'double', values: [x] });
  const atts: Record<string, Att> = {
    Conventions: 'CF-1.8',
    featureType: 'trajectory',
    title: `driftSWA Scope: ${s.name}`,
    request_name: s.name,
    request_id: s.id,
    simulation: run.id,
    model: run.model,
    model_version: s.versions[run.model] ?? 'unknown',
    source: run.source,
    components: components(s, run),
    body: run.body,
    mode: s.spec.mode,
    direction: directionOf(run),
    start_time: run.start,
    duration_hours: num(run.hours),
    output_step_seconds: num(run.step),
    radius_km: num(s.spec.radius),
    diffusivity_m2_s: num(s.spec.diffusion),
    current_error_m_s: num(s.spec.noise),
    data_through: s.through[run.source] ?? 'unknown',
    date_created: s.generated,
    configuration: JSON.stringify(s.spec),
    attribution: ATTRIBUTION,
    references: `${LINKS.opendrift} ${LINKS.parcels}`,
  };
  return netcdf(
    [
      ['trajectory', n],
      ['obs', nt],
    ],
    atts,
    vars,
  );
}

export function fileName(s: Summary, ext: 'csv' | 'nc', run?: RunSummary): string {
  const slug = s.name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${['driftswa', slug, directionOf(s.spec), s.id, run?.id].filter(Boolean).join('_')}.${ext}`;
}
