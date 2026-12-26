import type { Spec, Status } from '../contract';
import { rules } from './rules';
import { totals } from './runs';

export type ProblemCode =
  /** nombre vacío, de más de `max` caracteres o con caracteres de control */
  | 'name'
  /** versión o modo desconocidos, o campos que no corresponden al modo */
  | 'spec'
  | 'noPoints'
  | 'tooManyPoints'
  /** el punto `at` está fuera de la región */
  | 'outside'
  /** el punto `at` tiene una cantidad que no es un entero de 1 a `max` */
  | 'perPoint'
  | 'perRun'
  | 'radius'
  | 'diffusion'
  | 'noise'
  | 'noSources'
  | 'sources'
  | 'noBodies'
  | 'bodies'
  | 'noModels'
  | 'models'
  | 'flags'
  /** ninguna combinación de fuente y cuerpo es compatible */
  | 'noRuns'
  | 'tooManyRuns'
  | 'tooManyTracks'
  | 'noBack'
  | 'back'
  | 'sense'
  | 'hours'
  /** falta el instante de lanzamiento o no es una hora UTC en punto */
  | 'start'
  /** lanzamiento anterior a lo permitido: `max` son las horas hacia atrás */
  | 'startEarly'
  /** lanzamiento a menos de 24 h del final del pronóstico */
  | 'startLate'
  /** la simulación pasa del final del pronóstico: `max` son las horas posibles desde `start` */
  | 'beyond'
  /** la fuente spec.sources[`at`] no tiene datos suficientes: `max` son las horas disponibles */
  | 'noData'
  | 'full'
  | 'daily';

export type Problem = { code: ProblemCode; at?: number; max?: number };

const HOUR = 3_600_000;
const NAME_MAX = 60;
const ON_THE_HOUR = /^\d{4}-\d\d-\d\dT\d\d:00:00Z$/;

/** lista no vacía, sin repetidos y contenida en `known` */
const listed = <T>(list: T[], known: readonly T[]) => new Set(list).size === list.length && list.every((x) => known.includes(x));

export function check(name: string, spec: Spec, status: Status | null, now: number): Problem[] {
  const out: Problem[] = [];
  const add = (code: ProblemCode, extra: Omit<Problem, 'code'> = {}) => out.push({ code, ...extra });
  const limits = status?.limits ?? rules.limits;

  const clean = name.trim();
  const length = [...clean].length;
  if (length < 1 || length > NAME_MAX || /[\p{Cc}\p{Cs}]/u.test(clean)) add('name', { max: NAME_MAX });
  const past = spec.mode === 'past';
  if (spec.v !== 1 || (!past && spec.mode !== 'forecast')) return [...out, { code: 'spec' }];

  const [west, south, east, north] = rules.region;
  if (!spec.points.length) add('noPoints');
  if (spec.points.length > limits.points) add('tooManyPoints', { max: limits.points });
  spec.points.forEach((p, at) => {
    if (!(p.lon >= west && p.lon <= east && p.lat >= south && p.lat <= north)) add('outside', { at });
    if (!Number.isInteger(p.n) || p.n < 1 || p.n > limits.perPoint) add('perPoint', { at, max: limits.perPoint });
  });
  if (!(spec.radius >= 0 && spec.radius <= rules.radius.max)) add('radius', { max: rules.radius.max });
  if (!(spec.diffusion >= 0 && spec.diffusion <= rules.diffusion.max)) add('diffusion', { max: rules.diffusion.max });
  if (!(spec.noise >= 0 && spec.noise <= rules.noise.max)) add('noise', { max: rules.noise.max });

  if (!spec.sources.length) add('noSources');
  else if (!listed(spec.sources, rules.modes[spec.mode])) add('sources');
  if (!spec.bodies.length) add('noBodies');
  else if (!listed(spec.bodies, rules.bodies)) add('bodies');
  if (!spec.models.length) add('noModels');
  else if (!listed(spec.models, rules.models)) add('models');
  if ([spec.ekman, spec.tide, spec.stokes].some((f) => typeof f !== 'boolean')) add('flags');

  const { drifters, runs, tracks } = totals(spec);
  if (drifters > limits.perRun) add('perRun', { max: limits.perRun });
  if (!runs && spec.sources.length && spec.bodies.length && spec.models.length && (!past || spec.back.length)) add('noRuns');
  if (runs > limits.runs) add('tooManyRuns', { max: limits.runs });
  if (tracks > limits.tracks) add('tooManyTracks', { max: limits.tracks });

  if (past) {
    if (!spec.back.length) add('noBack');
    else if (!listed(spec.back, rules.back)) add('back');
    if (spec.sense !== 1 && spec.sense !== -1) add('sense');
    if (spec.start !== null || spec.hours !== 0) add('spec');
    if (status && spec.back.length) {
      const need = Math.max(...spec.back);
      spec.sources.forEach((source, at) => {
        const data = status.sources[source];
        const have = data ? (Date.parse(data.last) - Date.parse(data.first)) / HOUR : 0;
        if (!(have >= need)) add('noData', { at, max: Math.max(0, Math.floor(have || 0)) });
      });
    }
  } else {
    if (spec.back.length) add('spec');
    if (spec.sense !== 1) add('sense');
    const goodHours = rules.hours.includes(spec.hours);
    if (!goodHours) add('hours');
    const t = spec.start !== null && ON_THE_HOUR.test(spec.start) ? Date.parse(spec.start) : NaN;
    // descarta fechas imposibles como el 30 de febrero, igual que el buzón
    const start = !Number.isNaN(t) && new Date(t).toISOString() === spec.start?.replace('Z', '.000Z') ? t : NaN;
    if (Number.isNaN(start)) add('start');
    const data = status?.sources.glorys;
    if (status && !data) add('noData', { at: 0, max: 0 });
    if (!Number.isNaN(start)) {
      // se cuenta desde la hora en curso para que «72 h atrás» siga valiendo durante toda la hora
      const from = Math.floor(now / HOUR) * HOUR - rules.startBackHours * HOUR;
      if (start < from || (data && start < Date.parse(data.first))) add('startEarly', { max: rules.startBackHours });
      if (data) {
        const last = Date.parse(data.last);
        if (start > last - 24 * HOUR) add('startLate');
        else if (goodHours && start + spec.hours * HOUR > last) add('beyond', { max: Math.floor((last - start) / HOUR) });
      }
    }
  }

  if (status && status.active >= limits.active) add('full', { max: limits.active });
  if (status && status.today >= limits.perDay) add('daily', { max: limits.perDay });
  return out;
}
