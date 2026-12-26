import type { CustomLayerInterface, CustomRenderMethodInput, Map as GlMap } from 'maplibre-gl';
import type { Clock, LngLat, MapRun, TrackHit, Tracks, TrackStyle } from '../contract';
import { spanOf, type Span } from './clock';
import { colormap } from './colormap';
import { EARTH, mercX, mercY } from './geodesy';
import { buildProgram, shifted, type Program } from './gl';
import { nearest } from './pick';
import { weave, WIDTH, type Strands } from './strands';

/** Cuadriláteros por llamada: los que entran en índices de 16 bits. */
const BATCH = 16384;
/** px alrededor del centro de un derivador en los que un toque es para él. */
const GRIP = 5;
/** Posiciones que se conservan en la placa, contando simulaciones ocultas: alternar entre ellas no vuelve a subir nada. */
const KEEP = 1_500_000;

/*
 * Las posiciones viven en una textura por simulación y cada vértice deduce de su número qué tramo le toca. Así el paso con que
 * se recorre la trayectoria, la ventana del reloj y los derivadores que se ven son solo números que cambian en cada cuadro.
 */
const COMMON = `
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;
uniform sampler2D u_points;
uniform usampler2D u_drifters;
uniform sampler2D u_palette;
uniform mat4 u_matrix;
uniform vec2 u_half;
uniform int u_nt;
uniform int u_skip;
uniform int u_first;
uniform int u_count;
uniform int u_leads;

ivec2 cell(int n) { return ivec2(n & ${WIDTH - 1}, n / ${WIDTH}); }
vec2 stored(int row, int k) { return texelFetch(u_points, cell(row * u_nt + k), 0).xy; }
vec2 place(int row, float when) {
  int k = int(when);
  float part = when - float(k);
  vec2 p = stored(row, k);
  return part > 0.0 ? mix(p, stored(row, k + 1), part) : p;
}
vec2 pixel(vec2 p) {
  vec4 clip = u_matrix * vec4(p, 0.0, 1.0);
  return clip.xy / clip.w * u_half;
}
`;

const LINE_VERTEX = `${COMMON}
uniform int u_per;
uniform int u_from;
uniform int u_stride;
uniform vec2 u_span;
uniform vec2 u_tail;
uniform int u_by;
uniform vec2 u_scale;
uniform vec2 u_ground;
uniform float u_width;
uniform float u_rim;
uniform vec3 u_color;
flat out vec4 v_before;
flat out vec4 v_after;
flat out vec4 v_tone;
flat out vec3 v_line;
flat out vec3 v_color;

void main() {
  int quad = u_skip + gl_VertexID / 4;
  int row = u_first + u_count - 1 - quad / u_per;
  int k = u_from + (quad % u_per) * u_stride;
  uvec4 drifter = texelFetch(u_drifters, cell(row), 0);
  float last = min(u_span.y, float(drifter.x));
  float t0 = max(float(k), u_span.x);
  float t1 = min(float(k + u_stride), last);
  gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
  if (t1 <= t0) return;

  float before = max(float(k - u_stride), u_span.x);
  float after = min(float(k + 2 * u_stride), last);
  bool begins = before >= t0;
  bool ends = after <= t1;
  vec2 mb = place(row, t0);
  vec2 mc = place(row, t1);
  vec2 ma = begins ? mb : place(row, before);
  vec2 md = ends ? mc : place(row, after);
  vec2 a = pixel(ma);
  vec2 b = pixel(mb);
  vec2 c = pixel(mc);
  vec2 d = pixel(md);

  vec2 value = vec2(t0, t1);
  if (u_by == 1) {
    float own = distance(mb, mc) / (t1 - t0);
    value.x = begins ? own : 0.5 * (own + distance(ma, mb) / (t0 - before));
    value.y = ends ? own : 0.5 * (own + distance(mc, md) / (after - t1));
    value *= u_ground.y / cosh(3.14159265 * (1.0 - 2.0 * (mb.y + u_ground.x)));
  }
  vec2 fade = clamp(1.0 - abs(vec2(t0, t1) - u_tail.x) * u_tail.y, 0.0, 1.0);
  float core = 0.5 * u_width * (row < u_leads ? 1.3 : 1.0);
  float reach = core + u_rim + 0.5;
  float span = length(c - b);
  vec2 along = span > 1e-4 ? (c - b) / span : vec2(1.0, 0.0);
  int corner = gl_VertexID & 3;
  vec2 at = (corner < 2 ? b - along * reach : c + along * reach) + vec2(-along.y, along.x) * ((corner & 1) == 1 ? reach : -reach);
  gl_Position = vec4(at / u_half, 0.0, 1.0);
  v_before = vec4(a, b);
  v_after = vec4(c, d);
  v_tone = vec4(value * u_scale.x + u_scale.y, fade);
  v_line = vec3(core, begins ? 0.0 : 1.0, ends ? 0.0 : 1.0);
  v_color = u_by == 2 ? texelFetch(u_palette, ivec2(int(drifter.z) & 255, 1), 0).rgb : u_color;
}`;

/*
 * Cada píxel lo pinta el tramo que le queda más cerca de los tres vecinos: las uniones salen redondas a cualquier zoom y con
 * transparencia no se marcan, porque ningún punto de la unión se pinta dos veces.
 */
const LINE_FRAGMENT = `
precision highp float;
precision highp int;
precision highp sampler2D;
flat in vec4 v_before;
flat in vec4 v_after;
flat in vec4 v_tone;
flat in vec3 v_line;
flat in vec3 v_color;
uniform sampler2D u_palette;
uniform vec2 u_half;
uniform int u_by;
uniform float u_rim;
uniform float u_edge;
uniform float u_alpha;
uniform float u_taper;
out vec4 color;

float gap(vec2 p, vec2 a, vec2 b, out float t) {
  vec2 ab = b - a;
  t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  return length(p - a - t * ab);
}

void main() {
  vec2 p = gl_FragCoord.xy - u_half;
  float t;
  float other;
  float d = gap(p, v_before.zw, v_after.xy, t);
  if (d > v_line.x + u_rim + 0.5) discard;
  if (v_line.y > 0.0 && gap(p, v_before.xy, v_before.zw, other) < d) discard;
  if (v_line.z > 0.0 && gap(p, v_after.xy, v_after.zw, other) <= d) discard;
  float fade = mix(v_tone.z, v_tone.w, t);
  float half_width = v_line.x * mix(u_taper, 1.0, fade);
  float core = clamp(half_width - d + 0.5, 0.0, 1.0);
  float edge = u_edge * clamp((half_width + u_rim - d) / u_rim, 0.0, 1.0);
  vec3 ink = u_by < 2 ? texture(u_palette, vec2((clamp(mix(v_tone.x, v_tone.y, t), 0.0, 1.0) * 255.0 + 0.5) / 256.0, 0.25)).rgb : v_color;
  color = vec4(ink * core, core + edge * (1.0 - core)) * u_alpha * fade;
}`;

const DOT_VERTEX = `${COMMON}
uniform float u_when;
uniform bool u_rewind;
uniform int u_shape;
uniform bool u_by_point;
uniform vec3 u_color;
uniform float u_size;
uniform float u_rim;
out vec2 v_at;
flat out float v_size;
flat out float v_rim;
flat out int v_shape;
flat out vec3 v_color;

void main() {
  int row = u_first + u_count - 1 - (u_skip + gl_VertexID / 4);
  uvec4 drifter = texelFetch(u_drifters, cell(row), 0);
  float last = float(drifter.x);
  gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
  if (u_rewind && u_when > last) return;
  v_shape = u_shape >= 0 ? u_shape : !u_rewind && u_when >= last ? int(drifter.y) : 0;
  v_size = u_size * (row < u_leads ? 1.5 : 1.0) * (v_shape == 1 ? 1.35 : v_shape == 2 ? 1.2 : 1.0);
  v_rim = min(u_rim, 0.45 * v_size);
  v_color = u_by_point ? texelFetch(u_palette, ivec2(int(drifter.z) & 255, 1), 0).rgb : u_color;
  vec2 side = vec2((gl_VertexID & 1) == 1 ? 1.0 : -1.0, (gl_VertexID & 2) == 2 ? 1.0 : -1.0);
  v_at = side * (v_size + v_rim + 1.0);
  gl_Position = vec4((pixel(place(row, clamp(u_when, 0.0, last))) + v_at) / u_half, 0.0, 1.0);
}`;

/** Disco: en viaje o llegó al final. Cruz: varó. Anillo: salió de la región o de los datos. */
const DOT_FRAGMENT = `
precision highp float;
precision highp int;
in vec2 v_at;
flat in float v_size;
flat in float v_rim;
flat in int v_shape;
flat in vec3 v_color;
uniform float u_alpha;
out vec4 color;
void main() {
  float d = length(v_at) - v_size;
  if (v_shape == 1) {
    vec2 q = abs(vec2(v_at.x + v_at.y, v_at.x - v_at.y)) * 0.70711;
    float arm = 0.3 * v_size;
    d = min(max(q.x - v_size, q.y - arm), max(q.y - v_size, q.x - arm));
  } else if (v_shape == 2) {
    d = abs(d + 0.2 * v_size) - 0.24 * v_size;
  }
  float core = clamp(0.5 - d, 0.0, 1.0);
  float edge = 0.9 * clamp(v_rim + 0.5 - d, 0.0, 1.0);
  color = vec4(v_color * core, core + edge * (1.0 - core)) * u_alpha;
}`;

const COPY_VERTEX = `
void main() {
  gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0);
}`;

const COPY_FRAGMENT = `
precision highp float;
uniform sampler2D u_image;
out vec4 color;
void main() { color = texelFetch(u_image, ivec2(gl_FragCoord.xy), 0); }`;

const BY: Record<TrackStyle['by'], number> = { age: 0, speed: 1, point: 2, run: 3, solid: 3 };
const WHITE = [1, 1, 1];

function rgb(hex: string): number[] {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255].map((v) => v / 255);
}

interface Entry {
  strands: Strands;
  gpu: { points: WebGLTexture; drifters: WebGLTexture } | null;
}

interface Shown {
  run: MapRun;
  entry: Entry;
  strands: Strands;
  color: number[];
  span: Span | null;
}

interface Pen {
  first: number;
  count: number;
  width: number;
  alpha: number;
  edge: number;
  /** color fijo en vez del que pide el estilo */
  ink?: number[];
  stride: number;
}

/**
 * Trayectorias de los derivadores. Se dibujan en una textura del tamaño de la pantalla solo cuando cambia algo de lo que
 * muestran; los cuadros en los que nada más se mueve la corriente del fondo la copian.
 */
export class TracksLayer implements CustomLayerInterface {
  readonly id = 'tracks';
  readonly type = 'custom' as const;
  readonly renderingMode = '2d' as const;

  private map: GlMap | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private programs: { line: Program; dot: Program; copy: Program } | null = null;
  private quads: { vao: WebGLVertexArrayObject; indices: WebGLBuffer } | null = null;
  private palette: WebGLTexture | null = null;
  private target: { frame: WebGLFramebuffer; image: WebGLTexture; width: number; height: number } | null = null;

  /** una por juego de trayectorias, esté visible o no; las usadas último quedan al final */
  private readonly known = new Map<Tracks, Entry>();
  private shown: Shown[] = [];
  private style: TrackStyle = { by: 'age', palette: ['#5700ff', '#a8ff00'], range: [0, 72], width: 1.6, opacity: 0.9, leadOnly: false };
  private clock: Clock = { kind: 'all' };
  private selected: { run: string; drifter: number; k: number } | null = null;
  private readonly origin: [number, number];

  private inked = '';
  private drawn = '';
  private revision = 0;
  private last = 0;
  private slow = 0;
  /** cuánto más largo se hace el paso si el equipo no llega */
  private coarse = 1;

  constructor(region: [number, number, number, number]) {
    this.origin = [(mercX(region[0]) + mercX(region[2])) / 2, (mercY(region[1]) + mercY(region[3])) / 2];
  }

  get busy(): boolean {
    return this.shown.length > 0;
  }

  setRuns(runs: MapRun[]): void {
    this.shown = runs.filter((r) => r.tracks.n > 0 && r.tracks.nt > 0).map((run) => {
      const entry: Entry = this.known.get(run.tracks) ?? { strands: weave(run.tracks, this.origin), gpu: null };
      this.known.delete(run.tracks);
      this.known.set(run.tracks, entry);
      return { run, entry, strands: entry.strands, color: rgb(run.color), span: spanOf(run, run.tracks.nt, this.clock) };
    });
    this.trim();
    this.coarse = 1;
    this.touch();
  }

  setStyle(style: TrackStyle): void {
    this.style = { ...style, palette: style.palette.length ? style.palette : ['#ffffff'] };
    this.touch();
  }

  setClock(clock: Clock): void {
    const old = this.clock;
    if (old.kind === 'all' ? clock.kind === 'all' : clock.kind === old.kind && clock.at === old.at && clock.tail === old.tail) return;
    this.clock = clock;
    let changed = false;
    for (const s of this.shown) {
      const span = spanOf(s.run, s.strands.nt, clock);
      changed ||= !!span || !!s.span;
      s.span = span;
    }
    if (changed) this.touch();
  }

  setSelected(hit: TrackHit | null): void {
    this.selected = hit && { run: hit.run, drifter: hit.drifter, k: hit.k };
    this.touch();
  }

  /** Trayectoria visible a no más de `reach` px del punto. */
  at([lon, lat]: LngLat, zoom: number, reach: number): TrackHit | null {
    if (!this.shown.length) return null;
    const px = 1 / (512 * 2 ** zoom);
    const found = nearest(this.shown, mercX(lon) - this.origin[0], mercY(lat) - this.origin[1], reach * px, GRIP * px, this.style.leadOnly);
    if (!found) return null;
    const { run, strands } = this.shown[found.run];
    const drifter = strands.order[found.row];
    const at = drifter * run.tracks.nt + found.k;
    return { run: run.id, drifter, k: found.k, at: [run.tracks.lon[at], run.tracks.lat[at]] };
  }

  private touch(): void {
    this.revision++;
    this.map?.triggerRepaint();
  }

  /** Olvida las simulaciones ocultas más viejas cuando entre todas ocupan demasiado. */
  private trim(): void {
    const visible = new Set(this.shown.map((s) => s.entry));
    let total = 0;
    for (const { strands } of this.known.values()) total += strands.n * strands.nt;
    for (const [tracks, entry] of this.known) {
      if (total <= KEEP) return;
      if (visible.has(entry)) continue;
      total -= entry.strands.n * entry.strands.nt;
      this.known.delete(tracks);
      if (entry.gpu && this.gl && !this.gl.isContextLost()) {
        this.gl.deleteTexture(entry.gpu.points);
        this.gl.deleteTexture(entry.gpu.drifters);
      }
    }
  }

  onAdd(map: GlMap, context: WebGLRenderingContext | WebGL2RenderingContext): void {
    const gl = context as WebGL2RenderingContext;
    this.map = map;
    this.gl = gl;
    this.programs = {
      line: buildProgram(gl, LINE_VERTEX, LINE_FRAGMENT),
      dot: buildProgram(gl, DOT_VERTEX, DOT_FRAGMENT),
      copy: buildProgram(gl, COPY_VERTEX, COPY_FRAGMENT),
    };
    const corners = new Uint16Array(BATCH * 6);
    for (let q = 0; q < BATCH; q++) corners.set([0, 1, 2, 2, 1, 3].map((c) => 4 * q + c), 6 * q);
    this.quads = { vao: gl.createVertexArray()!, indices: gl.createBuffer()! };
    gl.bindVertexArray(this.quads.vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.quads.indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, corners, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    // Tras perder el contexto los identificadores viejos ya no valen.
    this.palette = null;
    this.target = null;
    this.inked = '';
    this.drawn = '';
    this.known.forEach((entry) => (entry.gpu = null));
  }

  onRemove(): void {
    const gl = this.gl;
    if (gl && !gl.isContextLost()) {
      for (const { gpu } of this.known.values()) {
        if (!gpu) continue;
        gl.deleteTexture(gpu.points);
        gl.deleteTexture(gpu.drifters);
      }
      gl.deleteTexture(this.palette);
      this.freeTarget(gl);
      if (this.quads) {
        gl.deleteVertexArray(this.quads.vao);
        gl.deleteBuffer(this.quads.indices);
      }
      if (this.programs) Object.values(this.programs).forEach((p) => gl.deleteProgram(p.id));
    }
    this.known.forEach((entry) => (entry.gpu = null));
    this.map = null;
    this.gl = null;
    this.programs = null;
    this.quads = null;
    this.target = null;
  }

  prerender(context: WebGLRenderingContext | WebGL2RenderingContext, { defaultProjectionData }: CustomRenderMethodInput): void {
    const gl = context as WebGL2RenderingContext;
    if (!this.map || !this.programs || !this.shown.length) return;
    const matrix = defaultProjectionData.mainMatrix;
    const { drawingBufferWidth: width, drawingBufferHeight: height } = gl;
    const key = [this.revision, width, height, matrix[0], matrix[5], matrix[12], matrix[13], matrix[15]].join();
    if (key === this.drawn) return;
    this.drawn = key;
    this.watch();

    this.ensureTarget(gl, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target!.frame);
    gl.viewport(0, 0, width, height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.CULL_FACE);
    gl.colorMask(true, true, true, true);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.shown.forEach(({ entry }) => (entry.gpu ??= this.upload(gl, entry.strands)));
    this.ink(gl);
    gl.bindVertexArray(this.quads!.vao);
    this.paint(gl, shifted(matrix, ...this.origin));
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  render(context: WebGLRenderingContext | WebGL2RenderingContext): void {
    const gl = context as WebGL2RenderingContext;
    if (!this.programs || !this.target || !this.shown.length) return;
    gl.useProgram(this.programs.copy.id);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.target.image);
    gl.uniform1i(this.programs.copy.uniform('u_image'), 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.quads!.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  private paint(gl: WebGL2RenderingContext, matrix: Float32Array): void {
    const { line, dot } = this.programs!;
    const ratio = this.map!.getPixelRatio();
    const zoom = this.map!.getZoom();
    const { style, selected } = this;
    const rim = 1.2 * ratio;
    for (const { id, uniform } of [line, dot]) {
      gl.useProgram(id);
      gl.uniform1i(uniform('u_points'), 0);
      gl.uniform1i(uniform('u_drifters'), 1);
      gl.uniform1i(uniform('u_palette'), 2);
      gl.uniformMatrix4fv(uniform('u_matrix'), false, matrix);
      gl.uniform2f(uniform('u_half'), gl.drawingBufferWidth / 2, gl.drawingBufferHeight / 2);
      gl.uniform1f(uniform('u_rim'), rim);
    }
    const visible = this.shown.filter((s) => s.span).map((s) => ({ ...s, span: s.span!, parts: this.parts(s.strands, matrix) }));
    const chosen = selected && visible.find((s) => s.run.id === selected.run);
    const row = chosen ? chosen.strands.order.indexOf(selected!.drifter) : -1;
    const focus = chosen && row >= 0 && (!style.leadOnly || row < chosen.strands.leads) ? chosen : null;
    const dim = focus ? 0.2 : 1;
    const width = style.width * ratio;

    gl.useProgram(line.id);
    for (const s of visible) {
      const stride = this.stride(s.strands, zoom);
      this.bind(gl, line, s);
      for (const part of s.parts) this.strokes(gl, s, { ...part, width, alpha: style.opacity * dim, edge: 0.6, stride });
    }

    // De lejos o con muchos derivadores los puntos se achican para no tapar los trayectos.
    const crowd = visible.reduce((sum, s) => sum + (style.leadOnly ? s.strands.leads : s.strands.n), 0);
    const size = ratio * Math.min(3.6, Math.max(1.8, 1.8 + (zoom - 4) * 0.55)) * Math.min(1, Math.max(0.55, (250 / crowd) ** 0.22));
    gl.useProgram(dot.id);
    if (this.clock.kind === 'all') {
      for (const s of visible) {
        this.bind(gl, dot, s);
        for (const part of s.parts) this.dots(gl, s, part, { when: 0, shape: 0, size: 0.62 * size, alpha: dim, ink: WHITE });
      }
    }
    for (const s of visible) {
      this.bind(gl, dot, s);
      for (const part of s.parts) this.dots(gl, s, part, { when: s.span.head ?? s.strands.nt, shape: -1, size, alpha: dim });
    }
    if (!focus) return;

    const one = { first: row, count: 1 };
    const wide = Math.max(2.4, style.width * 1.5) * ratio;
    gl.useProgram(line.id);
    this.bind(gl, line, focus);
    this.strokes(gl, focus, { ...one, width: wide + 3 * ratio, alpha: 1, edge: 0.9, stride: 1, ink: WHITE });
    this.strokes(gl, focus, { ...one, width: wide, alpha: 1, edge: 0.9, stride: 1 });
    gl.useProgram(dot.id);
    this.bind(gl, dot, focus);
    const big = 2.9 * ratio;
    if (focus.span.head === null) {
      this.dots(gl, focus, one, { when: 0, shape: 0, size: 0.75 * big, alpha: 1, ink: WHITE });
      this.dots(gl, focus, one, { when: selected!.k, shape: 2, size: 2 * big, alpha: 1, ink: WHITE });
    }
    this.dots(gl, focus, one, { when: focus.span.head ?? focus.strands.nt, shape: -1, size: 1.25 * big, alpha: 1 });
  }

  /** Tramos de filas con algo en pantalla, del último al primero: los derivadores centrales quedan encima. */
  private parts({ groups, n, leads }: Strands, matrix: Float32Array): { first: number; count: number }[] {
    const rows = this.style.leadOnly ? leads : n;
    const out: { first: number; count: number }[] = [];
    // Margen de sobra para el grosor y los puntos.
    const pad = 1.08;
    const onX = (x: number): number => (matrix[0] * x + matrix[12]) / matrix[15];
    const onY = (y: number): number => (matrix[5] * y + matrix[13]) / matrix[15];
    for (let g = groups.length - 1; g >= 0; g--) {
      const { first, count, box } = groups[g];
      if (first >= rows || onX(box[0]) > pad || onX(box[2]) < -pad || onY(box[1]) < -pad || onY(box[3]) > pad) continue;
      const near = out[out.length - 1];
      if (near && first + count === near.first) {
        near.first = first;
        near.count += count;
      } else out.push({ first, count });
    }
    return out;
  }

  /** De lejos varias posiciones caen en el mismo píxel: se saltean de a potencias de dos. */
  private stride({ step, nt }: Strands, zoom: number): number {
    const px = step * 512 * 2 ** zoom;
    const most = Math.min(16, Math.max(1, (nt - 1) / 4));
    return 2 ** Math.floor(Math.log2(Math.max(1, Math.min(most, (1.5 * this.coarse) / Math.max(px, 1e-3)))));
  }

  private bind(gl: WebGL2RenderingContext, { uniform }: Program, { entry, strands }: Shown): void {
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, entry.gpu!.drifters);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, entry.gpu!.points);
    gl.uniform1i(uniform('u_nt'), strands.nt);
    gl.uniform1i(uniform('u_leads'), strands.leads);
  }

  private strokes(gl: WebGL2RenderingContext, { run, span, color }: Shown & { span: Span }, pen: Pen): void {
    const { by, palette, range } = this.style;
    const { uniform } = this.programs!.line;
    const { stride } = pen;
    const from = Math.floor(span.lo / stride) * stride;
    const per = Math.ceil((span.hi - from) / stride);
    if (per <= 0 || span.hi <= span.lo) return;
    const hours = Math.abs(run.dt) / 3600e3;
    const gain = 1 / (range[1] - range[0] || 1);
    const comet = span.head !== null && Number.isFinite(span.tail) && span.tail > 0;
    gl.uniform1i(uniform('u_per'), per);
    gl.uniform1i(uniform('u_from'), from);
    gl.uniform1i(uniform('u_stride'), stride);
    gl.uniform2f(uniform('u_span'), span.lo, span.hi);
    gl.uniform2f(uniform('u_tail'), span.head ?? 0, comet ? 1 / span.tail : 0);
    gl.uniform1f(uniform('u_taper'), comet ? 0.4 : 1);
    gl.uniform1i(uniform('u_by'), pen.ink ? 3 : BY[by]);
    gl.uniform2f(uniform('u_scale'), by === 'age' ? hours * gain : gain, -range[0] * gain);
    gl.uniform2f(uniform('u_ground'), this.origin[1], (2 * Math.PI * EARTH * 1000) / (hours * 3600));
    gl.uniform1f(uniform('u_width'), pen.width);
    gl.uniform1f(uniform('u_edge'), pen.edge);
    gl.uniform1f(uniform('u_alpha'), pen.alpha);
    gl.uniform3fv(uniform('u_color'), pen.ink ?? (by === 'solid' ? rgb(palette[0]) : color));
    this.batches(gl, uniform, pen, pen.count * per);
  }

  private dots(
    gl: WebGL2RenderingContext,
    { span, color }: Shown & { span: Span },
    part: { first: number; count: number },
    look: { when: number; shape: number; size: number; alpha: number; ink?: number[] },
  ): void {
    const { uniform } = this.programs!.dot;
    gl.uniform1f(uniform('u_when'), look.when);
    gl.uniform1i(uniform('u_rewind'), Number(span.rewind));
    gl.uniform1i(uniform('u_shape'), look.shape);
    gl.uniform1i(uniform('u_by_point'), Number(!look.ink && this.style.by === 'point'));
    gl.uniform3fv(uniform('u_color'), look.ink ?? color);
    gl.uniform1f(uniform('u_size'), look.size);
    gl.uniform1f(uniform('u_alpha'), look.alpha);
    this.batches(gl, uniform, part, part.count);
  }

  private batches(gl: WebGL2RenderingContext, uniform: Program['uniform'], { first, count }: { first: number; count: number }, quads: number): void {
    gl.uniform1i(uniform('u_first'), first);
    gl.uniform1i(uniform('u_count'), count);
    for (let skip = 0; skip < quads; skip += BATCH) {
      gl.uniform1i(uniform('u_skip'), skip);
      gl.drawElements(gl.TRIANGLES, 6 * Math.min(BATCH, quads - skip), gl.UNSIGNED_SHORT, 0);
    }
  }

  private upload(gl: WebGL2RenderingContext, { xy, info }: Strands): NonNullable<Entry['gpu']> {
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    const points = this.texture(gl, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, WIDTH, xy.length / 2 / WIDTH, 0, gl.RG, gl.FLOAT, xy);
    const drifters = this.texture(gl, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16UI, WIDTH, info.length / 4 / WIDTH, 0, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, info);
    return { points, drifters };
  }

  /** Renglón 0: la paleta interpolada. Renglón 1: sus colores sueltos, uno por punto de lanzamiento, repetidos si no alcanzan. */
  private ink(gl: WebGL2RenderingContext): void {
    const { palette } = this.style;
    const name = palette.join();
    this.palette ??= this.texture(gl, gl.LINEAR);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.palette);
    if (name === this.inked) return;
    this.inked = name;
    const pixels = new Uint8Array(256 * 4 * 2);
    pixels.set(colormap(palette));
    for (let i = 0; i < 256; i++) pixels.set([...rgb(palette[i % palette.length]).map((v) => Math.round(255 * v)), 255], 1024 + 4 * i);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  }

  private texture(gl: WebGL2RenderingContext, filter: number): WebGLTexture {
    const id = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, id);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return id;
  }

  private ensureTarget(gl: WebGL2RenderingContext, width: number, height: number): void {
    if (this.target?.width === width && this.target.height === height) return;
    this.freeTarget(gl);
    const image = this.texture(gl, gl.NEAREST);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
    const frame = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, image, 0);
    this.target = { frame, image, width, height };
  }

  private freeTarget(gl: WebGL2RenderingContext): void {
    if (!this.target) return;
    gl.deleteFramebuffer(this.target.frame);
    gl.deleteTexture(this.target.image);
    this.target = null;
  }

  /** Si dibujar seguido no llega a unos 40 cuadros por segundo, se recorren las trayectorias con pasos más largos. */
  private watch(): void {
    const now = performance.now();
    const gap = now - this.last;
    this.last = now;
    if (gap > 250) this.slow = 0;
    else this.slow = Math.max(0, this.slow + (gap > 25 ? gap : -2 * gap));
    if (this.slow < 1200 || this.coarse >= 4) return;
    this.coarse *= 2;
    this.slow = 0;
  }
}
