import type { Map as GlMap } from 'maplibre-gl';
import type { Lang, LngLat, ReleasePoint, VesselFix } from '../contract';
import type { Region } from './style';
import { clamp, EARTH } from './geodesy';
import { HOLD } from './gestures';

const HULL = `<svg viewBox="-20 -20 40 40" width="40" height="40" aria-hidden="true"><path d="M0-17C5-10 7-4 7 3L6 14H-6L-7 3C-7-4-5-10 0-17Z"/><path class="mark" d="M0-8V9M-3.4 9H3.4"/></svg>`;
const DIAMOND = `<svg viewBox="-20 -20 40 40" width="40" height="40" aria-hidden="true"><path d="M0-13 13 0 0 13-13 0Z"/><path class="mark" d="M0-6V6M-6 0H6"/></svg>`;
const PIN = `<svg viewBox="-16 -16 32 32" width="32" height="32" aria-hidden="true"><path class="edge" d="M0-14V-5M0 14V5M-14 0H-5M14 0H5"/><path d="M0-14V-5M0 14V5M-14 0H-5M14 0H5"/><rect x="-2" y="-2" width="4" height="4"/></svg>`;

interface Handlers {
  moved: (i: number, p: LngLat, done: boolean) => void;
  tapped: (i: number) => void;
}

interface Marker {
  el: HTMLButtonElement;
  circle: HTMLDivElement;
  at: LngLat;
  n: number;
}

/** Por debajo de este radio en px el círculo queda tapado por el propio marcador. */
const HIDDEN_RADIUS = 11;

/** Barco, puntos de lanzamiento y punto consultado. Van en el DOM para que se puedan tocar, enfocar y leer. */
export class Overlay {
  private readonly vessel = document.createElement('div');
  private readonly pin = document.createElement('div');
  private readonly circles = document.createElement('div');
  private readonly group = document.createElement('div');
  private vesselAt: LngLat | null = null;
  private pinAt: LngLat | null = null;
  private markers: Marker[] = [];
  private radius = 0;
  private editable = false;
  private dragging: number | null = null;
  private lang: Lang = 'es';

  constructor(
    private readonly map: GlMap,
    host: HTMLElement,
    private readonly region: Region,
    private readonly on: Handlers,
  ) {
    this.vessel.className = 'map-vessel';
    this.pin.className = 'map-pin';
    this.pin.innerHTML = PIN;
    host.append(this.circles, this.pin, this.vessel, this.group);
    this.update();
  }

  setVessel(fix: VesselFix | null): void {
    this.vesselAt = fix ? [fix.lon, fix.lat] : null;
    if (fix) {
      const pointed = fix.heading !== null && Number.isFinite(fix.heading);
      const shape = pointed ? 'hull' : 'diamond';
      if (this.vessel.dataset.shape !== shape) {
        this.vessel.dataset.shape = shape;
        this.vessel.innerHTML = pointed ? HULL : DIAMOND;
      }
      (this.vessel.firstElementChild as SVGElement).style.transform = pointed ? `rotate(${fix.heading}deg)` : '';
    }
    this.update();
  }

  setPin(p: LngLat | null): void {
    this.pinAt = p;
    this.update();
  }

  setPoints(points: ReleasePoint[], radius: number, selected: number | null, editable: boolean): void {
    this.radius = radius;
    this.editable = editable;
    while (this.markers.length > points.length) {
      const { el, circle } = this.markers.pop()!;
      el.remove();
      circle.remove();
    }
    points.forEach((p, i) => {
      const m = (this.markers[i] ??= this.create(i));
      if (this.dragging !== i) m.at = [p.lon, p.lat];
      m.n = p.n;
      for (const el of [m.el, m.circle]) {
        el.classList.toggle('is-selected', i === selected);
        el.classList.toggle('is-fixed', !editable);
      }
      m.el.setAttribute('aria-pressed', String(i === selected));
    });
    if (this.dragging !== null && this.dragging >= points.length) this.dragging = null;
    this.name();
    this.update();
  }

  setLang(lang: Lang): void {
    this.lang = lang;
    this.name();
  }

  update(): void {
    this.put(this.vessel, this.vesselAt);
    this.put(this.pin, this.pinAt);
    this.markers.forEach((m) => this.place(m));
  }

  private name(): void {
    this.markers.forEach(({ el, n }, i) => {
      el.setAttribute('aria-label', this.lang === 'es' ? `Punto ${i + 1}, derivadores: ${n}` : `Point ${i + 1}, drifters: ${n}`);
    });
  }

  private place({ el, circle, at }: Marker): void {
    this.put(el, at);
    this.put(circle, at);
    const px = (this.radius / (2 * Math.PI * EARTH * Math.cos((at[1] * Math.PI) / 180))) * 512 * 2 ** this.map.getZoom();
    circle.hidden = px < HIDDEN_RADIUS;
    const size = `${(2 * px).toFixed(1)}px`;
    if (circle.hidden || circle.style.width === size) return;
    circle.style.width = circle.style.height = size;
    circle.style.margin = `${(-px).toFixed(1)}px`;
  }

  private put(el: HTMLElement, at: LngLat | null): void {
    el.hidden = !at;
    if (!at) return;
    const { x, y } = this.map.project(at);
    el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  }

  private create(i: number): Marker {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'map-point';
    el.innerHTML = `<span>${i + 1}</span>`;
    this.group.append(el);
    const circle = document.createElement('div');
    circle.className = 'map-radius';
    this.circles.append(circle);
    const m: Marker = { el, circle, at: [0, 0], n: 1 };

    let start: { id: number; x: number; y: number; dx: number; dy: number; time: number; moved: boolean } | null = null;
    // El mapa escucha en el mismo contenedor: sin esto, arrastrar un punto también lo movería.
    // Los puntos fijos sí dejan pasar el arrastre: desde ellos se puede correr el mapa.
    for (const type of ['mousedown', 'touchstart'] as const) {
      el.addEventListener(type, (e) => this.editable && e.stopPropagation(), { passive: true });
    }
    for (const type of ['click', 'dblclick'] as const) {
      el.addEventListener(type, (e) => e.stopPropagation());
    }
    el.addEventListener('pointerdown', (e) => {
      if (this.editable) e.stopPropagation();
      if (e.button !== 0 || !e.isPrimary) return;
      const p = this.map.project(m.at);
      if (this.editable) el.setPointerCapture(e.pointerId);
      start = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: p.x - e.clientX, dy: p.y - e.clientY, time: e.timeStamp, moved: false };
    });
    el.addEventListener('pointermove', (e) => {
      if (start?.id !== e.pointerId) return;
      if (this.editable) e.stopPropagation();
      const slack = e.pointerType === 'mouse' ? 3 : 7;
      if (!start.moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < slack) return;
      if (!start.moved) {
        start.moved = true;
        if (this.editable) {
          this.dragging = i;
          el.classList.add('is-dragging');
        }
      }
      if (this.dragging !== i) return;
      const p = this.map.unproject([e.clientX + start.dx, e.clientY + start.dy]);
      const [west, south, east, north] = this.region;
      m.at = [clamp(p.lng, west, east), clamp(p.lat, south, north)];
      this.place(m);
      this.on.moved(i, m.at, false);
    });
    const finish = (e: PointerEvent): void => {
      if (start?.id !== e.pointerId) return;
      // Sobre un punto fijo la pulsación larga es del mapa, que ya la atendió.
      const spent = start.moved || (!this.editable && e.timeStamp - start.time > HOLD);
      const dragged = this.dragging === i;
      start = null;
      this.dragging = null;
      el.classList.remove('is-dragging');
      if (dragged) this.on.moved(i, m.at, true);
      else if (!spent && e.type === 'pointerup') this.on.tapped(i);
    };
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', finish);
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      e.stopPropagation();
      this.on.tapped(i);
    });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    return m;
  }
}
