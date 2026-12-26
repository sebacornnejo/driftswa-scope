import { whereIs, type Span } from './clock';
import { BLOCK, placeAt, type Strands } from './strands';

export interface Layered {
  strands: Strands;
  span: Span | null;
}

export interface Found {
  /** posición en la lista de simulaciones */
  run: number;
  row: number;
  /** instante guardado más cercano */
  k: number;
}

/**
 * Trayectoria más cercana a un punto entre las que se ven. Todo en mercator relativo al origen.
 * Las cajas descartan casi todo: lo que se mide es solo lo que pasa cerca del toque. Un derivador a menos de `grip` le gana a
 * cualquier trayecto que pase por ahí, porque su punto es lo que se ve.
 */
export function nearest(runs: Layered[], x: number, y: number, reach: number, grip: number, leadOnly: boolean): Found | null {
  let best = reach * reach;
  let found: Found | null = null;
  let closest = grip * grip;
  let dot: Found | null = null;
  // Se empieza por la que está dibujada encima: a igual distancia gana la que se ve.
  for (let r = runs.length - 1; r >= 0; r--) {
    const { strands: s, span } = runs[r];
    if (!span) continue;
    const { xy, nt, blocks, perRow } = s;
    const rows = leadOnly ? s.leads : s.n;
    for (let row = 0; row < rows; row++) {
      const end = s.info[4 * row];
      const head = whereIs(span, end);
      if (head !== null) {
        const [hx, hy] = placeAt(s, row, head);
        const d = (hx - x) ** 2 + (hy - y) ** 2;
        if (d < best) {
          best = d;
          found = { run: r, row, k: Math.round(head) };
        }
        if (d < closest) {
          closest = d;
          dot = { run: r, row, k: Math.round(head) };
        }
      }
      const lo = span.lo;
      const hi = Math.min(span.hi, end);
      if (lo >= hi) continue;
      for (let b = Math.floor(lo / BLOCK); b < perRow && b * BLOCK < hi; b++) {
        const at = 4 * (row * perRow + b);
        const gx = Math.max(blocks[at] - x, 0, x - blocks[at + 2]);
        const gy = Math.max(blocks[at + 1] - y, 0, y - blocks[at + 3]);
        if (gx * gx + gy * gy >= best) continue;
        const from = Math.max(Math.floor(lo), b * BLOCK);
        const to = Math.min(Math.ceil(hi), (b + 1) * BLOCK);
        for (let k = from; k < to; k++) {
          const p = 2 * (row * nt + k);
          const ax = xy[p];
          const ay = xy[p + 1];
          const dx = xy[p + 2] - ax;
          const dy = xy[p + 3] - ay;
          const length = dx * dx + dy * dy;
          const t = Math.min(Math.min(1, hi - k), Math.max(Math.max(0, lo - k), length ? ((x - ax) * dx + (y - ay) * dy) / length : 0));
          const d = (ax + t * dx - x) ** 2 + (ay + t * dy - y) ** 2;
          if (d < best) {
            best = d;
            found = { run: r, row, k: k + Math.round(t) };
          }
        }
      }
    }
  }
  return dot ?? found;
}
