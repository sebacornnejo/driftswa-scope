import type { Field, GeoData } from '../contract';

/** Arma la corriente que recorren las partículas a partir de un Field y recuerda el resultado. */
export class Rasters {
  private land: GeoData['land'] | null = null;
  private coast = new Map<string, Uint32Array>();
  private ready = new WeakMap<Field, Uint8Array>();

  setLand(land: GeoData['land']): void {
    this.land = land;
    this.coast.clear();
    this.ready = new WeakMap();
  }

  /** u y v intercaladas; 0 = sin dato, como en Band.q. Null si al campo le falta alguna de las dos. */
  get(field: Field): Uint8Array | null {
    const known = this.ready.get(field);
    if (known) return known;
    const [u, v] = ['u', 'v'].map((name) => field.bands.find((b) => b.name === name)?.q);
    if (!u || !v) return null;
    const { nx, ny } = field;
    const data = new Uint8Array(nx * ny * 2);
    for (let i = 0; i < u.length; i++) {
      if (u[i] && v[i]) {
        data[2 * i] = u[i];
        data[2 * i + 1] = v[i];
      }
    }
    const coast = this.coastCells(field);
    if (coast) extend(data, nx, ny, coast);
    this.ready.set(field, data);
    return data;
  }

  /** Celdas de la grilla que pisan tierra en alguna parte. */
  private coastCells(field: Field): Uint32Array | null {
    if (!this.land) return null;
    const { nx, ny, lon0, lat0, dlon, dlat } = field;
    const key = [nx, ny, lon0, lat0, dlon, dlat].join();
    const known = this.coast.get(key);
    if (known) return known;
    const canvas = document.createElement('canvas');
    canvas.width = nx;
    canvas.height = ny;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.beginPath();
    for (const { geometry } of this.land.features) {
      for (const ring of geometry.coordinates) {
        const points = ring.map(([lon, lat]) => [(lon - lon0) / dlon + 0.5, (lat - lat0) / dlat + 0.5]);
        const outside = [
          points.every(([x]) => x < 0), points.every(([x]) => x > nx), points.every(([, y]) => y < 0), points.every(([, y]) => y > ny),
        ];
        if (outside.includes(true)) continue;
        points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.closePath();
      }
    }
    ctx.fill('evenodd');
    ctx.lineWidth = 0.6;
    ctx.stroke();
    const pixels = new Uint32Array(ctx.getImageData(0, 0, nx, ny).data.buffer);
    let count = 0;
    for (let i = 0; i < pixels.length; i++) if (pixels[i]) pixels[count++] = i;
    const cells = pixels.slice(0, count);
    this.coast.set(key, cells);
    return cells;
  }
}

/**
 * Las celdas que comparten agua y tierra suelen venir sin dato y dejan una franja vacía contra la costa.
 * Se completan dos hileras con el promedio de sus vecinas; mar adentro no se inventa nada.
 */
function extend(data: Uint8Array, nx: number, ny: number, coast: Uint32Array): void {
  for (let pass = 0; pass < 2; pass++) {
    const fresh: number[] = [];
    for (let n = 0; n < coast.length; n++) {
      const at = coast[n];
      if (data[2 * at]) continue;
      const i = at % nx;
      const j = (at - i) / nx;
      let count = 0;
      let u = 0;
      let v = 0;
      for (let b = j > 0 ? j - 1 : 0; b <= j + 1 && b < ny; b++) {
        for (let a = i > 0 ? i - 1 : 0; a <= i + 1 && a < nx; a++) {
          const k = 2 * (b * nx + a);
          if (!data[k]) continue;
          count++;
          u += data[k];
          v += data[k + 1];
        }
      }
      if (count) fresh.push(2 * at, Math.round(u / count), Math.round(v / count));
    }
    for (let k = 0; k < fresh.length; k += 3) {
      data[fresh[k]] = fresh[k + 1];
      data[fresh[k] + 1] = fresh[k + 2];
    }
  }
}
