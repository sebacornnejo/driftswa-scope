import type { Clock, MapRun } from '../contract';

const HOUR = 3600e3;

/** Qué instantes de una simulación se ven con el reloj puesto. */
export interface Span {
  /** tramo visible, en instantes; si lo > hi no queda estela pero sí el derivador */
  lo: number;
  hi: number;
  /** instante del reloj, sin recortar; null si no se está animando */
  head: number | null;
  /** largo de la estela, en instantes */
  tail: number;
  /** la fecha avanza y la simulación va hacia atrás: el derivador recorre su camino al revés */
  rewind: boolean;
}

/** null si a esa hora la simulación todavía no empezó. */
export function spanOf(run: Pick<MapRun, 't0' | 'dt'>, nt: number, clock: Clock): Span | null {
  const last = nt - 1;
  if (clock.kind === 'all') return { lo: 0, hi: last, head: null, tail: Infinity, rewind: false };
  const rewind = clock.kind === 'date' && run.dt < 0;
  const head = clock.kind === 'date' ? (clock.at - run.t0) / run.dt : (clock.at * HOUR) / Math.abs(run.dt);
  if (rewind ? head > last : !(head >= 0)) return null;
  const tail = (Math.max(0, clock.tail) * HOUR) / Math.abs(run.dt);
  return rewind
    ? { lo: Math.max(0, head), hi: Math.min(last, head + tail), head, tail, rewind }
    : { lo: Math.max(0, head - tail), hi: Math.min(last, head), head, tail, rewind };
}

/** Instante en que está un derivador que llega hasta `end`; null si todavía no aparece. */
export function whereIs(span: Span, end: number): number | null {
  if (span.head === null) return end;
  if (span.rewind && span.head > end) return null;
  return Math.min(end, Math.max(0, span.head));
}
