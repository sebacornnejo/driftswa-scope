import json from '../../../reglas.json';
import type { BodyKey, Limits, Mode, ModelKey, SourceKey } from '../contract';

export interface Rules {
  limits: Limits;
  /** oeste, sur, este, norte */
  region: [number, number, number, number];
  back: number[];
  hours: number[];
  startBackHours: number;
  /** [hasta cuántas horas, segundos entre posiciones] */
  sampling: [number, number][];
  radius: { max: number; default: number };
  diffusion: { max: number; default: number };
  /** error de la corriente en m/s; `days` es su tiempo de decorrelación */
  noise: { max: number; default: number; days: number };
  modes: Record<Mode, SourceKey[]>;
  parts: Record<SourceKey, ('ekman' | 'tide' | 'stokes')[]>;
  models: ModelKey[];
  bodies: BodyKey[];
  compat: Record<SourceKey, Record<BodyKey, string>>;
}

export const rules = json as unknown as Rules;
