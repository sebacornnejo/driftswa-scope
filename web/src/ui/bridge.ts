import { sample } from '../data/codec';
import { dict } from '../i18n';
import { bearing, compass, coord, speed } from '../nav/units';
import { openPanel, togglePanel } from './actions';
import { box, silence } from './box';
import { $, h, mount } from './dom';
import { fixInfo } from './fix';
import { alerts } from './notices';
import { invalidate, save, state, type PanelId } from './state';
import { world } from './world';

function position(): void {
  const t = dict(state.lang).bridge;
  const fix = state.fix;
  const pos = $('position');
  if (!fix) {
    pos.classList.remove('old');
    mount(pos, h('span', { class: 'label' }, t.none), h('button', { type: 'button', class: 'hintbtn', 'data-k': 'nopos', onclick: () => openPanel('boat') }, t.noneHint));
    return;
  }
  const label = fix.source === 'gps' ? t.gps : t.manual;
  const info = fixInfo(fix);
  const c = coord([fix.lon, fix.lat], state.units.coord, state.lang, info.coarse);
  pos.classList.toggle('old', info.old);
  mount(
    pos,
    h('span', { class: 'label' }, label),
    h(
      'button',
      { type: 'button', class: 'bigpos', 'data-k': 'pos', 'aria-label': [`${label}: ${c.lat}, ${c.lon}`, info.note, t.open].filter(Boolean).join('. '), onclick: () => openPanel('boat') },
      h('span', {}, c.lat),
      h('span', {}, c.lon),
    ),
    info.note ? h('span', { class: info.old || info.coarse ? 'fixnote warn' : 'fixnote', 'data-k': 'fixnote' }, info.note) : null,
  );
}

function below(): void {
  const d = dict(state.lang);
  const t = d.bridge;
  const out: Node[] = [];
  const item = (name: string, value: string, extra = '', cls = '') =>
    h('div', { class: cls }, h('span', { class: 'label' }, name), h('p', {}, h('b', { class: 'num' }, value), extra ? h('small', {}, ` ${extra}`) : null));
  const fix = state.fix;
  if (fix && world.today) {
    const u = sample(world.today, 'u', [fix.lon, fix.lat]);
    const v = sample(world.today, 'v', [fix.lon, fix.lat]);
    if (u !== null && v !== null) {
      const s = speed(Math.hypot(u, v), state.units.speed, state.lang);
      const brg = (Math.atan2(u, v) * 180) / Math.PI;
      out.push(item(t.current, s.value, `${s.unit} → ${compass(brg, state.lang)} ${bearing(brg)}`));
    }
  }
  if (box.status) {
    const quiet = silence() !== null;
    const busy = box.jobs?.some((j) => j.state === 'running');
    out.push(item(t.server, quiet ? t.serverQuiet : busy ? t.serverOk : t.serverIdle, '', quiet ? 'server quiet' : 'server'));
    out.push(item(d.nav.jobs, `${box.status.active}/${box.status.limits.active}`));
  }
  mount($('below'), ...out);
}

function tools(): void {
  const t = dict(state.lang);
  const count = alerts().length;
  const swap = () => {
    state.lang = state.lang === 'es' ? 'en' : 'es';
    save();
    invalidate();
  };
  const lang = h(
    'button',
    { type: 'button', class: 'tool', 'data-k': 'lang', lang: state.lang === 'es' ? 'en' : 'es', 'aria-label': state.lang === 'es' ? 'Switch to English' : 'Cambiar a español', onclick: swap },
    h('span', { class: state.lang === 'es' ? 'cur' : '' }, 'ES'),
    '/',
    h('span', { class: state.lang === 'en' ? 'cur' : '' }, 'EN'),
  );
  const tool = (key: string, id: PanelId, text: string, cls = '', name = text) =>
    h('button', { type: 'button', class: `tool ${cls}`, 'data-k': key, 'aria-label': name, 'aria-expanded': String(state.panel === id), 'aria-controls': 'dock', onclick: () => togglePanel(id) }, text);
  mount(
    $('tools'),
    tool('tool-notices', 'notices', count ? t.notices.button(count) : t.nav.notices, count ? 'deskonly alert' : 'deskonly'),
    lang,
    tool('tool-units', 'units', t.nav.units, 'deskonly'),
    tool('tool-about', 'about', '?', 'deskonly', t.nav.about),
    tool('tool-more', 'units', '≡', 'mobonly', `${t.nav.units}, ${t.nav.boat}, ${t.nav.about}`),
  );
}

export function bridge(): void {
  position();
  below();
  tools();
}
