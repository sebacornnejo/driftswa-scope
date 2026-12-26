import type { Run, Spec } from '../contract';
import { rules } from './rules';

/** Mismo orden que pipeline/corridas.py (docs/contrato.md). */
export function expandRuns(spec: Spec): Run[] {
  const durations = spec.mode === 'past' ? [...spec.back].sort((a, b) => a - b) : [spec.hours];
  const sources = rules.modes[spec.mode].filter((s) => spec.sources.includes(s));
  const bodies = rules.bodies.filter((b) => spec.bodies.includes(b));
  const out: Run[] = [];
  for (const model of rules.models.filter((m) => spec.models.includes(m)))
    for (const hours of durations)
      for (const source of sources)
        for (const body of bodies)
          if (rules.compat[source][body] !== 'no') out.push({ id: `${model}.${source}.${body}.${hours}`, model, source, body, hours });
  return out;
}

export function totals(spec: Spec): { drifters: number; runs: number; tracks: number } {
  const drifters = spec.points.reduce((sum, p) => sum + p.n, 0);
  const runs = expandRuns(spec).length;
  return { drifters, runs, tracks: drifters * runs };
}
