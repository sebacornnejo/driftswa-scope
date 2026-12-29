/**
 * Contrato entre la web, el buzón (buzon/worker.js) y el servidor de cálculo (pipeline/).
 * Cualquier cambio aquí obliga a revisar los tres. La explicación está en docs/contrato.md.
 */

export type LngLat = [lon: number, lat: number];
export type Lang = 'es' | 'en';
export type Text = Record<Lang, string>;

/* ------------------------------------------------------------------ pedido */

export type Mode = 'past' | 'forecast';
export type SourceKey = 'duacs' | 'globcurrent' | 'glorys';
/** agua a un nivel fijo (0 m, 15 m, promedio 0-15 m) o una boya real */
export type BodyKey = 'w0' | 'w15' | 'wavg' | 'carthe' | 'svp';
export type ModelKey = 'opendrift' | 'parcels';

export interface ReleasePoint {
  lon: number;
  lat: number;
  /** derivadores en el punto, 1..50. El primero sale exactamente del punto. */
  n: number;
}

/** Lo que pide una persona. Es JSON y viaja tal cual al buzón. */
export interface Spec {
  v: 1;
  mode: Mode;
  points: ReleasePoint[];
  /** km alrededor de cada punto donde se reparten los demás derivadores, 0..25 */
  radius: number;
  /** difusividad horizontal del paso aleatorio, m²/s, 0..100 */
  diffusion: number;
  /**
   * Error típico de la corriente, m/s, 0..0.2. Cada derivador menos el primero de cada punto lleva una velocidad extra al azar,
   * que cambia despacio (se renueva en unos 3 días). Es lo que abre el conjunto como lo hace el error real.
   */
  noise: number;
  /** past: horas hacia atrás desde el último dato. Un lanzamiento por valor. Vacío en forecast. */
  back: number[];
  /** past: 1 hacia adelante (dónde estarían hoy), -1 hacia atrás (de dónde viene el agua) */
  sense: 1 | -1;
  /** forecast: lanzamiento, ISO UTC en punto («2026-12-27T06:00:00Z»). null en past. */
  start: string | null;
  /** forecast: horas de simulación. 0 en past. */
  hours: number;
  sources: SourceKey[];
  /** componentes que se suman a la geostrófica (globcurrent) o a la del modelo (glorys) */
  ekman: boolean;
  tide: boolean;
  stokes: boolean;
  bodies: BodyKey[];
  models: ModelKey[];
}

/** Una simulación concreta: el pedido se despliega en varias (ver lib/runs.ts y pipeline/corridas.py). */
export interface Run {
  /** «opendrift.globcurrent.w15.72»: modelo.fuente.cuerpo.horas */
  id: string;
  model: ModelKey;
  source: SourceKey;
  body: BodyKey;
  /** duración en horas */
  hours: number;
}

/* ------------------------------------------------------------------ buzón */

export type JobState = 'queued' | 'running' | 'ready' | 'failed';
export type FailCode = 'data' | 'land' | 'timeout' | 'internal';

/** Ficha pública de un pedido. */
export interface Job {
  id: string;
  name: string;
  /** pide contraseña: sin ella no se ven ni los puntos */
  locked: boolean;
  /** sal del PBKDF2 en base64, solo si locked */
  salt?: string;
  state: JobState;
  /** 0..100 mientras calcula */
  progress: number;
  fail?: FailCode;
  /** pedidos por delante, solo en queued */
  ahead?: number;
  created: string;
  /** cuándo quedó lista, ISO UTC */
  done?: string;
  /** cuándo se borra sola, ISO UTC */
  expires: string;
  /** resumen para la lista; ausente si locked */
  brief?: { mode: Mode; /** faltan en pedidos anteriores a este campo */ sense?: 1 | -1; hours?: number[]; points: number; drifters: number; runs: number; sources: SourceKey[]; at: LngLat };
  /** bytes a bajar de cada parte, cuando está lista */
  bytes?: { summary: number; tracks: number; fields: number };
}

export type PartKey = 'summary' | 'tracks' | 'fields';

export interface SourceStatus {
  /** primer y último instante disponibles, ISO UTC */
  first: string;
  last: string;
}

export interface Limits {
  points: number;
  perPoint: number;
  /** derivadores por simulación */
  perRun: number;
  runs: number;
  /** derivadores por simulación × simulaciones */
  tracks: number;
  active: number;
  perDay: number;
  /** horas que un resultado queda disponible */
  keepHours: number;
}

export interface Notice {
  id: string;
  level: 'info' | 'warn' | 'error';
  code: 'stale' | 'download' | 'compute' | 'manual';
  source?: string;
  last?: string;
  text?: Text;
}

/** GET /v1/status */
export interface Status {
  v: 1;
  /** último contacto del servidor de cálculo, ISO UTC; null si nunca */
  seen: string | null;
  sources: Partial<Record<SourceKey | 'surface', SourceStatus>>;
  notices: Notice[];
  limits: Limits;
  active: number;
  today: number;
  /** cuándo se libera el próximo lugar si está lleno */
  nextFree: string | null;
}

/** POST /v1/jobs */
export interface NewJob {
  name: string;
  spec: Spec;
  /** solo si es cerrado: la clave derivada (32 bytes) y su sal (16 bytes), en base64 */
  lock?: { salt: string; key: string };
  /** SHA-256 en hexadecimal del secreto que permite borrar el pedido */
  owner: string;
}

export type ApiError = 'full' | 'daily' | 'visitor' | 'invalid' | 'gone' | 'forbidden' | 'unavailable';

/* -------------------------------------------------------------- resultado */

export interface RunStats {
  /** km en línea recta entre salida y llegada, promedio del conjunto */
  net: number;
  /** km recorridos, promedio */
  path: number;
  /** m/s, promedio y máximo */
  mean: number;
  max: number;
  /** km, radio cuadrático medio alrededor del centro al final */
  spread: number;
  stranded: number;
  left: number;
}

export interface RunSummary extends Run {
  ok: boolean;
  /** instante de salida, ISO UTC */
  start: string;
  sense: 1 | -1;
  /** segundos entre posiciones guardadas */
  step: number;
  /** cantidad de instantes, incluida la salida */
  nt: number;
  /** derivadores */
  n: number;
  /** índice en el archivo fields */
  field: number;
  stats: RunStats | null;
  /**
   * Trayectoria del derivador que sale exactamente de cada punto, para ver algo sin bajar tracks.
   * Una lista por punto: [lon0, lat0, dlon1, dlat1, …] en diezmilésimas de grado (diferencias). Se corta en el último instante válido.
   */
  lead: number[][];
  /** por punto: cómo terminó ese derivador */
  leadWhy: EndReason[];
  /** km, por punto e instante: radio cuadrático medio del grupo de ese punto */
  spread: number[][];
}

/** Archivo summary: gzip(JSON) */
export interface Summary {
  v: 1;
  id: string;
  name: string;
  spec: Spec;
  generated: string;
  /** último dato usado de cada fuente, ISO UTC */
  through: Partial<Record<SourceKey | 'surface', string>>;
  runs: RunSummary[];
  /** advertencias para mostrar junto al resultado; los textos están en i18n */
  warnings: string[];
  versions: Partial<Record<ModelKey, string>>;
}

export type EndReason = 0 | 1 | 2;

/** Una simulación decodificada del archivo tracks. */
export interface Tracks {
  id: string;
  nt: number;
  n: number;
  /** grados; [derivador * nt + instante]. Después de `end` se repite la última posición. */
  lon: Float32Array;
  lat: Float32Array;
  /** último instante válido de cada derivador */
  end: Uint16Array;
  /** 0 llegó al final, 1 varó en la costa, 2 salió de la región o de los datos */
  why: Uint8Array;
  /** a qué punto de lanzamiento pertenece */
  point: Uint8Array;
}

/* ------------------------------------------------------------------ campos */

export type Transform = 'lin' | 'log10' | 'l20';

export interface Band {
  name: string;
  /** 0 = sin dato; 1..255 = min..max en el espacio transformado */
  q: Uint8Array;
  min: number;
  max: number;
  tf: Transform;
}

/** Grilla regular lon/lat. Fila 0 al norte. lon0/lat0 son el centro de la primera celda. */
export interface Field {
  id: string;
  day: string;
  nx: number;
  ny: number;
  lon0: number;
  lat0: number;
  dlon: number;
  /** negativo */
  dlat: number;
  bands: Band[];
}

export interface Place {
  name: string;
  lon: number;
  lat: number;
  /** 1 siempre visible, 2 desde zoom 5, 3 desde zoom 6.5 */
  rank: 1 | 2 | 3;
  kind: 'city' | 'port' | 'sea' | 'island';
  side?: 'left' | 'right';
  en?: string;
}

/** public/geo/*.json */
export interface GeoData {
  land: GeoJSON.FeatureCollection<GeoJSON.Polygon>;
  isobaths: GeoJSON.FeatureCollection<GeoJSON.LineString, { depth: number }>;
  places: Place[];
}

export interface VesselFix {
  lon: number;
  lat: number;
  accuracy: number | null;
  source: 'gps' | 'manual';
  time: number;
  heading: number | null;
  speed: number | null;
}

/* ------------------------------------------------------------------ mapa */

/** qué colorea las trayectorias */
export type ColorBy = 'age' | 'speed' | 'run' | 'point' | 'solid';

/** Una simulación lista para dibujar. */
export interface MapRun {
  id: string;
  tracks: Tracks;
  /** ms UTC de la salida */
  t0: number;
  /** ms entre instantes, negativo si es hacia atrás */
  dt: number;
  /** color propio, para colorBy = run y para el punto final */
  color: string;
}

export interface TrackStyle {
  by: ColorBy;
  /** colores de la paleta, del mínimo al máximo */
  palette: string[];
  /** rango de la escala: horas para age, m/s para speed */
  range: [number, number];
  /** grosor en px y opacidad 0..1 */
  width: number;
  opacity: number;
  /** solo el derivador que sale exactamente del punto */
  leadOnly: boolean;
}

/**
 * Reloj de la animación.
 * all: trayectorias completas, sin animar.
 * date: `at` es ms UTC; age: `at` son horas desde el lanzamiento de cada simulación.
 * tail: horas de estela visible detrás de cada derivador; Infinity = todo lo recorrido.
 */
export type Clock = { kind: 'all' } | { kind: 'date' | 'age'; at: number; tail: number };

export interface TrackHit {
  run: string;
  drifter: number;
  /** instante más cercano */
  k: number;
  at: LngLat;
}

export interface MapEvents {
  tap: (p: LngLat) => void;
  hold: (p: LngLat) => void;
  hover: (p: LngLat | null) => void;
  /** se arrastró el punto de lanzamiento i */
  pointMoved: (i: number, p: LngLat, done: boolean) => void;
  pointTap: (i: number) => void;
  /** se tocó una trayectoria */
  trackTap: (hit: TrackHit) => void;
  userPan: () => void;
  ready: () => void;
}

export interface MapView {
  on<K extends keyof MapEvents>(e: K, fn: MapEvents[K]): void;
  setGeo(geo: GeoData): void;
  /** corriente media para las partículas del fondo; null las apaga */
  setFlow(cur: Field | null): void;
  /** intensidad de las partículas 0..1: más tenues cuando hay trayectorias encima */
  setFlowStrength(k: number): void;
  setRuns(runs: MapRun[]): void;
  setTrackStyle(s: TrackStyle): void;
  /** se llama en cada cuadro de la animación: tiene que ser barato */
  setClock(c: Clock): void;
  /** resalta un derivador; null quita el resalte */
  setSelected(hit: TrackHit | null): void;
  /** puntos de lanzamiento editables, con su radio en km y su número */
  setPoints(points: ReleasePoint[], radius: number, selected: number | null, editable: boolean): void;
  setOverlay(name: 'isobaths' | 'graticule' | 'places', on: boolean): void;
  setLang(lang: Lang): void;
  setVessel(fix: VesselFix | null, follow: boolean): void;
  setPin(p: LngLat | null): void;
  flyTo(p: LngLat, zoom?: number): void;
  fitRegion(): void;
  /** encuadra oeste, sur, este, norte */
  fitBox(box: [number, number, number, number]): void;
  setPadding(p: { top: number; right: number; bottom: number; left: number }): void;
  zoomBy(delta: number): void;
  resize(): void;
}
