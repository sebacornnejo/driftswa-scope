import type { Tracks } from '../contract';
import { mercX, mercY } from './geodesy';

/** Ancho de las texturas de posiciones: el mínimo que garantiza WebGL2. Tiene que ser potencia de dos (ver cell() en tracks.ts). */
export const WIDTH = 2048;
/** Tramos por caja del índice de búsqueda. */
export const BLOCK = 16;

/** Derivadores consecutivos que se dibujan o se saltean juntos según se vean o no. */
export interface Group {
  first: number;
  count: number;
  /** oeste, norte, este, sur en mercator relativo al origen */
  box: [number, number, number, number];
}

/** Una simulación preparada para la placa y para buscar en ella. */
export interface Strands {
  n: number;
  nt: number;
  /** fila → derivador: primero los que salen exactamente de cada punto y después el resto, punto por punto */
  order: Uint16Array;
  /** cuántas filas del principio son derivadores centrales */
  leads: number;
  /** mercator relativo al origen, [2 * (fila * nt + instante)], completado hasta llenar renglones de WIDTH */
  xy: Float32Array;
  /** por fila: último instante, motivo del final, punto y un lugar libre */
  info: Uint16Array;
  groups: Group[];
  /** cajas de BLOCK tramos: [4 * (fila * perRow + bloque)] */
  blocks: Float32Array;
  perRow: number;
  /** desplazamiento típico entre dos instantes, en mercator */
  step: number;
}

/**
 * mercY por tabla: con medio millón de posiciones los logaritmos se notan en un teléfono. Entre dos entradas el error es de
 * una milésima de píxel al zoom máximo.
 */
const SLOTS = 8192;
const [SOUTH, NORTH] = [-75, -15];
const table = Float64Array.from({ length: SLOTS + 1 }, (_, i) => mercY(SOUTH + (i / SLOTS) * (NORTH - SOUTH)));
function quickY(lat: number): number {
  const at = ((lat - SOUTH) / (NORTH - SOUTH)) * SLOTS;
  if (!(at >= 0 && at < SLOTS)) return mercY(lat);
  const i = at | 0;
  return table[i] + (at - i) * (table[i + 1] - table[i]);
}

export function weave(t: Tracks, origin: readonly [number, number]): Strands {
  const { n, nt } = t;
  const seen = new Set<number>();
  const lead: number[] = [];
  const rest: number[] = [];
  for (let i = 0; i < n; i++) {
    if (seen.has(t.point[i])) rest.push(i);
    else {
      seen.add(t.point[i]);
      lead.push(i);
    }
  }
  rest.sort((a, b) => t.point[a] - t.point[b] || a - b);
  const order = Uint16Array.from([...lead, ...rest]);

  const xy = new Float32Array(2 * WIDTH * Math.max(1, Math.ceil((n * nt) / WIDTH)));
  const info = new Uint16Array(4 * WIDTH * Math.max(1, Math.ceil(n / WIDTH)));
  const perRow = Math.max(1, Math.ceil((nt - 1) / BLOCK));
  const blocks = new Float32Array(4 * n * perRow);
  const groups: Group[] = [];
  const steps: number[] = [];
  const every = Math.max(1, Math.floor((n * nt) / 2000));

  for (let row = 0; row < n; row++) {
    const i = order[row];
    const end = Math.min(nt - 1, t.end[i]);
    info.set([end, t.why[i], t.point[i]], 4 * row);
    const base = 2 * row * nt;
    for (let k = 0; k < nt; k++) {
      // Se repite la última posición aunque el archivo no lo haga: después del final no hay nada que dibujar.
      const from = i * nt + Math.min(k, end);
      const at = base + 2 * k;
      xy[at] = mercX(t.lon[from]) - origin[0];
      xy[at + 1] = quickY(t.lat[from]) - origin[1];
      if (k && k <= end && (row * nt + k) % every === 0) steps.push(Math.hypot(xy[at] - xy[at - 2], xy[at + 1] - xy[at - 1]));
    }

    const fresh = !row || row === lead.length || (row > lead.length && t.point[i] !== t.point[order[row - 1]]);
    if (fresh) groups.push({ first: row, count: 0, box: [Infinity, Infinity, -Infinity, -Infinity] });
    const group = groups[groups.length - 1];
    group.count++;
    const { box } = group;
    for (let b = 0; b < perRow; b++) {
      let west = Infinity;
      let north = Infinity;
      let east = -Infinity;
      let south = -Infinity;
      const to = Math.min(nt - 1, (b + 1) * BLOCK);
      for (let k = b * BLOCK; k <= to; k++) {
        const x = xy[base + 2 * k];
        const y = xy[base + 2 * k + 1];
        if (x < west) west = x;
        if (x > east) east = x;
        if (y < north) north = y;
        if (y > south) south = y;
      }
      const at = 4 * (row * perRow + b);
      blocks[at] = west;
      blocks[at + 1] = north;
      blocks[at + 2] = east;
      blocks[at + 3] = south;
      box[0] = Math.min(box[0], west);
      box[1] = Math.min(box[1], north);
      box[2] = Math.max(box[2], east);
      box[3] = Math.max(box[3], south);
    }
  }
  steps.sort((a, b) => a - b);
  return { n, nt, order, leads: lead.length, xy, info, groups, blocks, perRow, step: steps[Math.floor(steps.length * 0.75)] ?? 0 };
}

/** Posición interpolada entre instantes. */
export function placeAt(s: Strands, row: number, when: number): [number, number] {
  const k = Math.min(s.nt - 1, Math.floor(when));
  const part = when - k;
  const at = 2 * (row * s.nt + k);
  if (part <= 0) return [s.xy[at], s.xy[at + 1]];
  return [s.xy[at] + part * (s.xy[at + 2] - s.xy[at]), s.xy[at + 1] + part * (s.xy[at + 3] - s.xy[at + 1])];
}
