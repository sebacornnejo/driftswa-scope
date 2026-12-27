import type { Clock, Field, LngLat, MapView } from './contract';
import { dayLabel, dict } from './i18n';
import { DEVICE } from './lib/mine';
import { rules } from './lib/rules';
import { createMap } from './map';
import { coord } from './nav/units';
import { openLink } from './ui/access';
import { closeCard, hooks, isMobile, locate, openPanel, resumeFollow, togglePanel } from './ui/actions';
import { boatPanel } from './ui/boat';
import { box, refresh, refreshIfOld, startPolling, watchers } from './ui/box';
import { bridge } from './ui/bridge';
import { cardBody, cardTitle, spot } from './ui/card';
import { $, h, mount } from './ui/dom';
import { addPoint, canUndo, dropAt, form, movePoint, startOutbox, ui, undo } from './ui/form';
import { jobsPanel } from './ui/jobs';
import { legend } from './ui/legend';
import { startMeter } from './ui/meter';
import { alerts, floating, noticesPanel, reload } from './ui/notices';
import { button, icon } from './ui/parts';
import { focusName, resultPanel } from './ui/result';
import { aboutPanel, unitsPanel } from './ui/settings';
import { simFoot, simPanel } from './ui/sim';
import { invalidate, onRender, state, type PanelId } from './ui/state';
import { closeOptions, currentClock, initTimeline, output, stepTime, stop, timeline, togglePlay } from './ui/time';
import { closeResult, followPending, frame, mapRuns, meanFlow, openResult, trackStyle, view } from './ui/view';
import { drifters, place } from './ui/words';
import { inRegion, loadGeo, loadToday, world } from './ui/world';

let map: MapView | null = null;
try {
  map = createMap($('map'), rules.region);
} catch (e) {
  state.mapError = e instanceof Error && e.message === 'webgl2' ? 'webgl' : 'mapfail';
  console.error(e);
}

/* ------------------------------------------------------------- mapa */

/** lo último que se le pasó al mapa, para no repetirle lo mismo */
const sent = new Map<string, string>();
function changed(key: string, value: unknown): boolean {
  const s = JSON.stringify(value) ?? '';
  if (sent.get(key) === s) return false;
  sent.set(key, s);
  return true;
}

let shownFlow: Field | null | undefined;

const hasResult = (): boolean => view.now?.phase === 'ready';
/** el paso «¿Dónde?» está a la vista: tocar el mapa agrega un punto */
const placing = (): boolean => ui.placing || (state.panel === 'sim' && ui.step === 'where' && !isMobile());

/** Sin resultado se ve la corriente de hoy; con uno, la media que vivieron sus derivadores. */
function wantedFlow(): Field | null {
  if (!state.overlays.particles) return null;
  return hasResult() ? meanFlow() : world.today;
}

function syncMap(): void {
  const m = map;
  if (!m) return;
  const flow = wantedFlow();
  if (flow !== shownFlow) {
    shownFlow = flow;
    m.setFlow(flow);
  }
  const v = view.now;
  if (changed('runs', [v?.id, !!v?.full, v?.phase === 'ready' ? [...v.on].sort() : []])) m.setRuns(mapRuns());
  if (hasResult()) {
    const style = trackStyle();
    if (changed('style', style)) m.setTrackStyle(style);
  }
  sendClock(currentClock());
  if (changed('hit', state.hit)) m.setSelected(state.hit);

  // los puntos del formulario mandan mientras se arma un pedido
  const drafting = placing() || state.panel === 'sim' || !hasResult();
  const spec = v?.summary?.spec;
  const points = drafting ? form.points : (spec?.points ?? []);
  const radius = drafting ? form.radius : (spec?.radius ?? 0);
  if (changed('points', [points, radius, drafting && ui.selected, drafting])) m.setPoints(points, radius, drafting ? ui.selected : null, drafting);

  for (const o of ['isobaths', 'places', 'graticule'] as const) if (changed(o, state.overlays[o])) m.setOverlay(o, state.overlays[o]);
  if (changed('lang', state.lang)) m.setLang(state.lang);
  const following = state.follow && !state.followPaused;
  if (changed('vessel', [state.fix, following])) m.setVessel(state.fix, following);
  if (changed('pin', state.held)) m.setPin(state.held);
}

function sendClock(c: Clock): void {
  if (hasResult() && changed('clock', c.kind === 'all' ? c : [c.kind, c.at, String(c.tail)])) map?.setClock(c);
}
output.set = sendClock;

function syncPadding(): void {
  if (!map) return;
  const dock = $('dock');
  const card = $('card');
  const foot = $('foot').getBoundingClientRect();
  const pad = { top: $('bridge').offsetHeight, right: 0, bottom: innerHeight - foot.top, left: 0 };
  if (isMobile()) {
    const sheet = !dock.hidden ? dock : !card.hidden ? card : null;
    // offsetTop no ve la animación de entrada: se mide la hoja ya apoyada
    if (sheet) pad.bottom = innerHeight - sheet.offsetTop;
  } else {
    if (!dock.hidden) pad.left = dock.getBoundingClientRect().right;
    if (!card.hidden) pad.right = innerWidth - card.offsetLeft;
  }
  if (changed('padding', pad)) map.setPadding(pad);
}

/* ------------------------------------------------------------ pintado */

const TITLES: Record<PanelId, (t: ReturnType<typeof dict>) => string> = {
  sim: (t) => t.nav.sim,
  jobs: (t) => t.nav.jobs,
  result: (t) => t.nav.result,
  boat: (t) => t.nav.boat,
  notices: (t) => t.nav.notices,
  units: (t) => t.units.title,
  about: (t) => t.nav.about,
};
const BODIES: Record<PanelId, () => Node[]> = {
  sim: simPanel,
  jobs: jobsPanel,
  result: resultPanel,
  boat: boatPanel,
  notices: noticesPanel,
  units: unitsPanel,
  about: aboutPanel,
};

let lastPanel = '';

function panels(): void {
  const t = dict(state.lang);
  const dock = $('dock');
  dock.hidden = !state.panel;
  const foot = dock.querySelector<HTMLElement>('.pfoot')!;
  foot.hidden = state.panel !== 'sim';
  if (state.panel) {
    $('dock-title').textContent = TITLES[state.panel](t);
    const body = dock.querySelector<HTMLElement>('.pbody')!;
    mount(body, ...BODIES[state.panel]());
    if (state.panel === 'sim') mount(foot, ...simFoot());
    // un paso o un pedido distinto se empiezan a leer desde arriba
    const id = `${state.panel}:${state.panel === 'result' ? `${view.now?.id}${view.now?.phase}` : ''}`;
    if (lastPanel !== id) body.scrollTop = 0;
    lastPanel = id;
  } else lastPanel = '';

  const card = $('card');
  const s = state.hit ? spot() : null;
  card.hidden = !s;
  if (s) {
    $('card-title').textContent = cardTitle();
    mount(card.querySelector<HTMLElement>('.pbody')!, ...cardBody(s));
  }

  for (const el of [dock, card]) {
    el.querySelector('.pclose')!.setAttribute('aria-label', t.close);
    el.querySelector('.grab')!.setAttribute('aria-label', t.drag);
  }
}

let lastStep: string | null = null;
/** El paso recién abierto queda a la vista aunque el anterior fuera largo. */
function followStep(): void {
  if (state.panel !== 'sim' || ui.step === lastStep) return;
  const first = lastStep === null;
  lastStep = ui.step;
  if (!first) document.querySelector('.step.open')?.scrollIntoView({ block: 'start' });
}

function tabs(): void {
  const t = dict(state.lang).nav;
  const count = alerts().length;
  const tab = (id: PanelId, text: string, cls = '') =>
    h('button', { type: 'button', class: cls, 'data-k': `tab-${id}`, 'aria-expanded': String(state.panel === id), 'aria-controls': 'dock', onclick: () => togglePanel(id) }, text);
  const notices = tab('notices', t.notices, count ? 'mobonly alert' : 'mobonly');
  if (count) notices.append(h('b', {}, String(count)));
  const jobs = tab('jobs', t.jobs, box.news.length ? 'alert' : '');
  if (box.news.length) jobs.append(h('b', {}, String(box.news.length)));
  mount($('tabs'), tab('sim', t.sim), jobs, tab('result', t.result), tab('boat', t.boat, 'deskonly'), notices);
}

const ICONS = {
  fit: 'M3 8V3h5M16 3h5v5M21 16v5h-5M8 21H3v-5',
  tracks: 'M3 8V3h5M16 3h5v5M21 16v5h-5M8 21H3v-5M7 15c4 0 3-6 6-6 2 0 2 3 4 3',
  centre: 'M12 2v5M12 17v5M2 12h5M17 12h5M8 8h8v8H8z',
};

function mapControls(): void {
  const t = dict(state.lang);
  const btn = (text: string | Node, label: string, key: string, run: () => void, extra: Record<string, string> = {}) =>
    h('button', { type: 'button', 'aria-label': label, title: label, 'data-k': key, onclick: run, ...extra }, text);
  const paused = state.follow && state.followPaused;
  const zoom = (by: number) => {
    view.framed = false;
    map?.zoomBy(by);
  };
  const centre = () => {
    if (!state.fix) return state.panel === 'boat' ? locate() : openPanel('boat');
    if (state.follow) resumeFollow();
    map?.flyTo([state.fix.lon, state.fix.lat], 7);
  };
  mount(
    $('mapctl'),
    btn('+', t.zoomIn, 'zin', () => zoom(1)),
    btn('−', t.zoomOut, 'zout', () => zoom(-1)),
    btn(icon(ICONS.fit), t.fit, 'fit', () => {
      view.framed = false;
      pauseFollow();
      map?.fitRegion();
    }),
    hasResult() ? btn(icon(ICONS.tracks), t.fitTracks, 'fit-tracks', () => ((view.framed = true), pauseFollow(), frame())) : null,
    btn(icon(ICONS.centre), paused ? t.boat.resume : t.centre, 'centre', centre, state.follow ? { class: paused ? 'paused' : 'following', 'aria-pressed': String(!paused) } : {}),
  );
  $('mapctl').hidden = !map;
}

/** Barra sobre el mapa: marcar puntos en el teléfono, o qué hacer con el punto tocado. */
function heldMenu(): void {
  const t = dict(state.lang);
  const el = $('held');
  const p = state.held;
  el.hidden = !p && !ui.placing;
  el.classList.toggle('placing', ui.placing);
  if (ui.placing) {
    const total = form.points.reduce((s, q) => s + q.n, 0);
    el.setAttribute('aria-label', t.sim.placing);
    mount(
      el,
      h('p', { role: 'status' }, ui.note || t.sim.placing, h('small', {}, `${t.count.points(form.points.length)} · ${drifters(total)}`)),
      button('p-undo', t.sim.undo, undo, 'act', { disabled: !canUndo() }),
      button('p-done', t.sim.done, () => {
        ui.placing = false;
        openPanel('sim');
      }, 'act solid'),
    );
    return;
  }
  if (!p) return;
  const done = () => ((state.held = null), invalidate());
  el.setAttribute('aria-label', t.held.title);
  mount(
    el,
    h('p', {}, place(p), inRegion(p) ? null : h('small', { class: 'warn' }, t.held.outside)),
    inRegion(p) ? button('h-drop', t.held.drop, () => ((state.held = null), dropAt(p)), 'act solid') : null,
    h('button', { type: 'button', class: 'icon', 'aria-label': t.close, 'data-k': 'h-x', onclick: done }, '×'),
  );
}

/** Sin resultado, un renglón dice qué se ve de fondo. */
function footline(): void {
  const t = dict(state.lang).flow;
  const day = world.today?.day;
  mount(
    $('footline'),
    h('span', {}, day && state.overlays.particles ? t.today(dayLabel(day, state.lang)) : t.none, day && state.overlays.particles ? h('span', { class: 'deskonly' }, ` · ${t.credit}`) : null),
    state.panel === 'sim' || form.points.length ? null : h('span', { class: 'deskonly' }, t.invite),
  );
}

function render(): void {
  const t = dict(state.lang);
  document.documentElement.lang = state.lang;
  document.title = view.now?.summary ? `${view.now.summary.name} · ${t.brand}` : t.title;
  $('map').setAttribute('aria-label', t.mapLabel);

  panels();
  document.body.classList.toggle('dock-open', !$('dock').hidden);
  document.body.classList.toggle('card-open', !$('card').hidden);
  document.body.classList.toggle('has-result', hasResult());
  bridge();
  tabs();
  mapControls();
  heldMenu();
  mount($('legend'), ...legend());
  timeline();
  if (hasResult()) {
    const name = v_flow();
    $('legend').title = name;
  } else footline();
  syncMap();
  mount($('floating'), ...floating());
  syncPadding();
  followStep();

  const hash = view.now ? `#r=${view.now.id}` : '';
  if (hash !== location.hash) history.replaceState(null, '', hash || location.pathname + location.search);
}

const v_flow = (): string => (meanFlow() ? dict(state.lang).flow.mean(focusName()) : '');

/* ------------------------------------------------------------- paneles */

function initPanels(): void {
  const root = document.documentElement;
  for (const el of [$('dock'), $('card')]) {
    const close = () => (el.id === 'dock' ? openPanel(null) : closeCard());
    el.querySelector('.pclose')!.addEventListener('click', close);
    const grab = el.querySelector<HTMLElement>('.grab')!;
    const resize = (px: number) => root.style.setProperty('--sheet', `${Math.round(Math.min(innerHeight * 0.78, Math.max(120, px)))}px`);
    let start: { y: number; h: number } | null = null;
    let last = 0;
    grab.addEventListener('pointerdown', (e) => {
      start = { y: e.clientY, h: el.offsetHeight };
      last = start.h;
      grab.setPointerCapture(e.pointerId);
    });
    grab.addEventListener('pointermove', (e) => {
      if (!start) return;
      last = start.h + start.y - e.clientY;
      resize(last);
    });
    const end = () => {
      if (!start) return;
      start = null;
      if (last < 90) {
        root.style.removeProperty('--sheet');
        close();
      } else syncPadding();
    };
    grab.addEventListener('pointerup', end);
    grab.addEventListener('pointercancel', end);
    grab.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      e.stopPropagation();
      resize(el.offsetHeight + (e.key === 'ArrowUp' ? 60 : -60));
      syncPadding();
    });
  }
  hooks.focusPanel = (which) => $(`${which}-title`).focus({ preventScroll: true });
  hooks.opened = (id) => {
    if (id === 'jobs' || id === 'sim') refreshIfOld();
    if (id !== 'sim') ui.placing = false;
  };
}

function initKeys(): void {
  addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const el = e.target as HTMLElement;
    if (e.key === 'Escape') {
      if (state.held) state.held = null;
      else if (ui.placing) {
        ui.placing = false;
        return openPanel('sim');
      } else if (closeOptions()) return;
      else if (state.hit) return closeCard();
      else if (state.panel) return openPanel(null);
      else return stop();
      invalidate();
      return;
    }
    if (!hasResult() || el.closest('input, select, textarea, #map')) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      stepTime(e.key === 'ArrowLeft' ? -1 : 1);
    } else if (e.key === ' ' && !el.closest('button, a, summary')) {
      e.preventDefault();
      togglePlay();
    }
  });
}

/* --------------------------------------------------------------- gestos */

function pauseFollow(): void {
  if (!state.follow || state.followPaused) return;
  state.followPaused = true;
  invalidate();
}

let dragged = false;

// tocar el mapa con el mouse le da el foco: las flechas lo correrían en vez de mover la hora
$('map').addEventListener('pointerup', () => {
  const el = document.activeElement as HTMLElement | null;
  if (hasResult() && el?.closest('#map')) el.blur();
});

function initMap(m: MapView): void {
  m.on('tap', (p) => {
    if (placing()) return addPoint(p);
    if (state.held || state.hit) {
      state.held = null;
      state.hit = null;
    } else if (!hasResult()) state.held = p;
    invalidate();
  });
  m.on('hold', (p) => {
    if (placing()) return addPoint(p);
    state.held = p;
    invalidate();
  });
  m.on('hover', (p) => {
    const c = p && coord(p, state.units.coord, state.lang);
    $('cursor').textContent = c ? `${c.lat}  ${c.lon}` : '';
  });
  m.on('pointMoved', (i, p, done) => {
    if (i < 0 || i >= form.points.length) return;
    // la posición previa al arrastre queda en el historial una sola vez
    movePoint(i, p, !dragged);
    dragged = !done;
  });
  m.on('pointTap', (i) => {
    if (hasResult() && state.panel !== 'sim' && !ui.placing) return;
    ui.selected = i;
    ui.step = 'where';
    if (ui.placing) invalidate();
    else openPanel('sim', false);
  });
  m.on('trackTap', (hit) => {
    if (placing()) return addPoint(hit.at);
    state.hit = hit;
    state.held = null;
    if (isMobile()) state.panel = null;
    invalidate();
  });
  // la persona mira otra cosa: se sigue recibiendo la posición, pero sin recentrar
  m.on('userPan', () => {
    view.framed = false;
    pauseFollow();
  });
  hooks.fly = (p: LngLat, zoom?: number) => {
    view.framed = false;
    if (!state.fix || p[0] !== state.fix.lon || p[1] !== state.fix.lat) pauseFollow();
    m.flyTo(p, zoom);
  };
  hooks.frame = (b) => {
    pauseFollow();
    m.fitBox(b);
  };
}

/* ------------------------------------------------------------ arranque */

async function ground(): Promise<void> {
  try {
    map?.setGeo(await loadGeo());
    state.geoFailed = false;
  } catch (e) {
    state.geoFailed = true;
    console.warn(e);
  }
  invalidate();
}

const saving = (): boolean => !!(navigator as { connection?: { saveData?: boolean } }).connection?.saveData;

async function background(): Promise<void> {
  if (saving()) return;
  try {
    await loadToday();
  } catch (e) {
    console.warn(e);
  }
  invalidate();
}

function fromHash(): void {
  const q = new URLSearchParams(location.hash.slice(1));
  const id = q.get('r');
  const code = q.get('d');
  // el código sale de la barra de direcciones en cuanto se dibuja la página
  if (code) {
    void openLink(code);
    if (!id) return view.now ? invalidate() : openPanel('jobs');
  }
  if (id && /^[a-z0-9_-]{6,64}$/i.test(id)) openResult(id);
  else if (view.now) closeResult();
}

onRender(render);
startMeter();
initPanels();
initKeys();
initTimeline();
if (map) initMap(map);
watchers.changed = followPending;
reload.geo = () => void ground();
startPolling();
startOutbox();

addEventListener('hashchange', fromHash);
// el enlace del correo se abrió en otra pestaña: esta también queda habilitada
addEventListener('storage', (e) => {
  if (e.key === DEVICE) invalidate();
});
addEventListener('online', () => {
  if (state.geoFailed) void ground();
  if (!world.today) void background();
  invalidate();
});
addEventListener('offline', invalidate);
addEventListener('resize', () => {
  map?.resize();
  invalidate();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stop();
  else invalidate();
});
// lo que falta para vencer y la edad de la posición avanzan aunque no llegue nada nuevo
setInterval(() => {
  if (!document.hidden) invalidate();
}, 30_000);

// en pantalla grande el formulario ya abierto explica solo de qué se trata
if (!isMobile() && !location.hash) state.panel = 'sim';
fromHash();
render();
void ground();
void refresh();
void background();
