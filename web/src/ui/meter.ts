import { invalidate } from './state';

/** Cuánto se bajó en esta sesión: a bordo se paga por megabyte. */
export const meter = { used: 0 };

export function startMeter(): void {
  if (!('PerformanceObserver' in window)) return;
  const count = (list: PerformanceEntry[]) => {
    for (const e of list as PerformanceResourceTiming[]) meter.used += e.transferSize || 0;
    invalidate();
  };
  try {
    for (const type of ['navigation', 'resource']) {
      new PerformanceObserver((l) => count(l.getEntries())).observe({ type, buffered: true });
    }
  } catch {
    /* navegador sin soporte: no se muestra el contador */
  }
}
