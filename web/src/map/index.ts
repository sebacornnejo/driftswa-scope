import { Map as GlMap, type GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import './map.css';
import type { GeoData, Lang, LngLat, MapEvents, MapView, VesselFix } from '../contract';
import { Camera, MAX_ZOOM, MIN_ZOOM } from './camera';
import { FlowLayer } from './flow';
import { circle, clipLine } from './geodesy';
import { listenGestures } from './gestures';
import { EdgeLabels, graticuleLines, stepFor } from './graticule';
import { depthLabel, installLabels, PlaceLabels } from './labels';
import { Overlay } from './overlay';
import { Rasters } from './raster';
import { baseStyle, empty, OVERLAYS } from './style';
import { TracksLayer } from './tracks';

const TITLE: Record<Lang, string> = { es: 'Mapa del Atlántico Sudoccidental', en: 'Map of the Southwestern Atlantic' };

function requireWebgl2(): void {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) throw new Error('webgl2');
  gl.getExtension('WEBGL_lose_context')?.loseContext();
}

/** Distancia en px hasta la que un toque cuenta como sobre una trayectoria. */
const REACH = { mouse: 7, finger: 18 };
/** Con trayectorias en pantalla la corriente del fondo queda en segundo plano. */
const BEHIND = 0.4;

const sharpness = (): number => Math.min(2, window.devicePixelRatio || 1);

export function createMap(container: HTMLElement, region: [number, number, number, number]): MapView {
  requireWebgl2();

  const listeners: { [K in keyof MapEvents]?: MapEvents[K][] } = {};
  const emit = <K extends keyof MapEvents>(name: K, ...args: Parameters<MapEvents[K]>): void => {
    listeners[name]?.forEach((fn) => (fn as (...a: Parameters<MapEvents[K]>) => void)(...args));
  };

  const camera = new Camera(container, region, () => emit('userPan'));
  let map: GlMap;
  try {
    map = new GlMap({
      container,
      style: baseStyle(region),
      ...camera.home(),
      transformConstrain: camera.constrain,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      maxPitch: 0,
      renderWorldCopies: false,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      rollEnabled: false,
      trackResize: false,
      clickTolerance: window.matchMedia('(pointer: coarse)').matches ? 7 : 3,
      fadeDuration: 180,
      pixelRatio: sharpness(),
      canvasContextAttributes: { contextType: 'webgl2', powerPreference: 'high-performance' },
    });
  } catch {
    throw new Error('webgl2');
  }
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();

  const rasters = new Rasters();
  const flow = new FlowLayer(rasters, region);
  const tracks = new TracksLayer(region);
  const names = new PlaceLabels();

  const surface = document.createElement('div');
  surface.className = 'map-overlay';
  const edges = document.createElement('div');
  edges.className = 'map-edges';
  edges.setAttribute('aria-hidden', 'true');
  surface.append(edges);
  map.getCanvasContainer().append(surface);
  const edgeLabels = new EdgeLabels(map, edges, region);
  const overlay = new Overlay(map, surface, region, {
    moved: (i, p, done) => emit('pointMoved', i, p, done),
    tapped: (i) => emit('pointTap', i),
  });

  /* Lo último que pidió la interfaz. El estilo tarda en cargar y se vuelve a armar si se pierde el contexto. */
  let live = false;
  let ready = false;
  let lang: Lang = 'es';
  let geo: GeoData | null = null;
  let vessel: VesselFix | null = null;
  let strength = 1;
  let step = 0;
  const visible = { isobaths: true, graticule: true, places: true };

  const fill = (source: string, data: GeoJSON.GeoJSON): void => {
    if (live) void map.getSource<GeoJSONSource>(source)?.setData(data);
  };
  const feature = (geometry: GeoJSON.Geometry, properties: object = {}): GeoJSON.Feature => ({ type: 'Feature', properties: { ...properties }, geometry });

  function drawLabeled(): void {
    if (!geo) return;
    fill('isobaths', {
      type: 'FeatureCollection',
      features: geo.isobaths.features.flatMap(({ geometry, properties: { depth } }) =>
        clipLine(geometry.coordinates as LngLat[], region).map((coordinates) => feature({ type: 'LineString', coordinates }, { depth, icon: depthLabel(depth) })),
      ),
    });
    drawPlaces(true);
  }

  function drawPlaces(anew = false): void {
    if (!live || !geo) return;
    if (anew) names.set(geo.places, lang);
    const { left, top, right, bottom } = camera.padding;
    const next = names.arrange(map, { left, top, right: container.clientWidth - right, bottom: container.clientHeight - bottom });
    if (next) fill('places', next);
  }

  const balance = (): void => flow.setStrength(strength * (tracks.busy ? BEHIND : 1));

  function drawAccuracy(): void {
    const wide = vessel?.accuracy != null && vessel.accuracy > 100;
    fill('accuracy', wide ? feature({ type: 'Polygon', coordinates: [circle([vessel!.lon, vessel!.lat], vessel!.accuracy!)] }) : empty());
  }

  function applyOverlay(name: keyof typeof visible): void {
    if (live) OVERLAYS[name].forEach((id) => map.setLayoutProperty(id, 'visibility', visible[name] ? 'visible' : 'none'));
  }

  function sync(): void {
    const next = stepFor(map.getZoom(), container.clientWidth < 560);
    if (next !== step) {
      step = next;
      fill('graticule', graticuleLines(region, step));
    }
    edgeLabels.update(step, camera.padding);
    drawPlaces();
    overlay.update();
  }

  map.on('style.load', () => {
    live = true;
    map.addLayer(flow, 'land');
    map.addLayer(tracks, 'accuracy-fill');
    if (geo) fill('land', geo.land);
    drawLabeled();
    drawAccuracy();
    (Object.keys(visible) as (keyof typeof visible)[]).forEach(applyOverlay);
    step = 0;
    sync();
  });
  // MapLibre rearma el estilo al recuperar el contexto y vuelve a disparar style.load.
  map.on('webglcontextlost', () => (live = false));
  map.once('load', () => {
    ready = true;
    emit('ready');
  });
  map.on('move', sync);

  camera.attach(map);
  installLabels(map, () => {
    drawLabeled();
    edgeLabels.clear();
    sync();
  });

  const resize = (): void => {
    if (map.getPixelRatio() !== sharpness()) map.setPixelRatio(sharpness());
    map.resize();
    camera.resized();
    sync();
  };
  let size = '';
  new ResizeObserver(() => {
    const now = `${container.clientWidth}x${container.clientHeight}`;
    if (size && now !== size) resize();
    size = now;
  }).observe(container);

  const holder = map.getCanvasContainer();
  listenGestures(map, {
    tap: (p, touch) => {
      const hit = tracks.at(p, map.getZoom(), touch ? REACH.finger : REACH.mouse);
      if (hit) emit('trackTap', hit);
      else emit('tap', p);
    },
    hold: (p) => emit('hold', p),
    hover: (p) => {
      holder.classList.toggle('is-over-track', !!p && !!tracks.at(p, map.getZoom(), REACH.mouse));
      emit('hover', p);
    },
  });

  const setTitle = (): void => map.getCanvas().setAttribute('aria-label', TITLE[lang]);
  setTitle();

  return {
    on(name, fn) {
      ((listeners[name] ??= []) as (typeof fn)[]).push(fn);
      if (name === 'ready' && ready) queueMicrotask(fn as () => void);
    },
    setGeo(next) {
      geo = next;
      rasters.setLand(geo.land);
      flow.refresh();
      fill('land', geo.land);
      drawLabeled();
    },
    setFlow: (cur) => flow.show(cur),
    setFlowStrength(k) {
      strength = k;
      balance();
    },
    setRuns(runs) {
      tracks.setRuns(runs);
      balance();
    },
    setTrackStyle: (style) => tracks.setStyle(style),
    setClock: (clock) => tracks.setClock(clock),
    setSelected: (hit) => tracks.setSelected(hit),
    setPoints: (points, radius, selected, editable) => overlay.setPoints(points, radius, selected, editable),
    setOverlay(name, on) {
      visible[name] = on;
      applyOverlay(name);
      if (name === 'graticule') {
        edgeLabels.on = on;
        sync();
      }
    },
    setLang(next) {
      if (next === lang) return;
      lang = next;
      edgeLabels.setLang(lang);
      overlay.setLang(lang);
      setTitle();
      drawPlaces(true);
      sync();
    },
    setVessel(fix, follow) {
      vessel = fix;
      overlay.setVessel(fix);
      drawAccuracy();
      camera.follow(fix && follow ? [fix.lon, fix.lat] : null);
    },
    setPin: (p) => overlay.setPin(p),
    flyTo: (p, zoom) => camera.flyTo(p, zoom),
    fitRegion: () => camera.fitRegion(),
    fitBox: (box) => camera.fitBox(box),
    setPadding(p) {
      camera.setPadding(p);
      sync();
    },
    zoomBy: (delta) => camera.zoomBy(delta),
    resize,
  };
}
