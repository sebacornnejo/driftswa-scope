import type { LngLat, VesselFix } from '../contract';
import { invalidate, state, type GpsError, type PanelId } from './state';

export const hooks = {
  /** lleva el mapa a un punto */
  fly: (_p: LngLat, _zoom?: number) => undefined as void,
  /** encuadra oeste, sur, este, norte */
  frame: (_box: [number, number, number, number]) => undefined as void,
  /** foco al abrir y cerrar paneles */
  focusPanel: (_which: 'dock' | 'card') => undefined as void,
  /** se abrió un panel: la lista y el estado se piden recién ahí */
  opened: (_id: PanelId) => undefined as void,
};

const mobileQuery = matchMedia('(max-width: 759px)');
export const isMobile = (): boolean => mobileQuery.matches;
mobileQuery.addEventListener('change', invalidate);

let opener: HTMLElement | null = null;

export function openPanel(id: PanelId | null, focus = true): void {
  if (id && !state.panel) opener = document.activeElement as HTMLElement | null;
  state.panel = id;
  state.held = null;
  // en el teléfono solo hay lugar para una hoja
  if (id && isMobile()) state.hit = null;
  invalidate();
  if (id) {
    hooks.opened(id);
    if (focus) queueMicrotask(() => hooks.focusPanel('dock'));
  } else if (opener?.isConnected) opener.focus();
}

export const togglePanel = (id: PanelId): void => openPanel(state.panel === id ? null : id);

export function closeCard(): void {
  // si el foco estaba en la ficha vuelve al mapa, para no quedar perdido en la página
  if (document.getElementById('card')?.contains(document.activeElement)) {
    queueMicrotask(() => document.querySelector<HTMLElement>('#map canvas')?.focus({ preventScroll: true }));
  }
  state.hit = null;
  invalidate();
}

/* ------------------------------------------------------------- posición */

let watch: number | null = null;

const reason = (e: GeolocationPositionError): GpsError => (e.code === 1 ? 'denied' : e.code === 3 ? 'timeout' : 'unavailable');

function take(pos: GeolocationPosition): VesselFix {
  const c = pos.coords;
  return {
    lon: c.longitude,
    lat: c.latitude,
    accuracy: c.accuracy,
    source: 'gps',
    time: pos.timestamp,
    heading: c.heading !== null && Number.isFinite(c.heading) ? c.heading : null,
    speed: c.speed !== null && Number.isFinite(c.speed) ? c.speed : null,
  };
}

const options: PositionOptions = { enableHighAccuracy: true, timeout: 20000, maximumAge: 10000 };

export function locate(then?: (p: LngLat) => void): void {
  if (!('geolocation' in navigator)) {
    state.gpsError = 'unsupported';
    invalidate();
    return;
  }
  state.locating = true;
  state.gpsError = null;
  invalidate();
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.locating = false;
      state.followPaused = false;
      setFix(take(pos));
      const p: LngLat = [pos.coords.longitude, pos.coords.latitude];
      hooks.fly(p);
      then?.(p);
    },
    (e) => {
      state.locating = false;
      state.gpsError = reason(e);
      invalidate();
    },
    options,
  );
}

export function setFollow(on: boolean): void {
  if (watch !== null) navigator.geolocation.clearWatch(watch);
  watch = null;
  state.follow = on && 'geolocation' in navigator;
  state.followPaused = false;
  if (state.follow) {
    state.gpsError = null;
    watch = navigator.geolocation.watchPosition(
      (pos) => {
        state.gpsError = null;
        setFix(take(pos));
      },
      (e) => {
        state.gpsError = reason(e);
        if (e.code === 1) setFollow(false);
        invalidate();
      },
      options,
    );
  }
  invalidate();
}

export function resumeFollow(): void {
  state.followPaused = false;
  invalidate();
}

export function setFix(fix: VesselFix | null): void {
  state.fix = fix;
  invalidate();
}
