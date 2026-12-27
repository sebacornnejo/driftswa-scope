import { dict } from '../i18n';
import { ApiFail } from '../lib/api';
import { mailPrint } from '../lib/crypto';
import { device } from '../lib/mine';
import { api } from './box';
import { h } from './dom';
import { button } from './parts';
import { invalidate, state } from './state';

/** Descargas autorizadas: el enlace que llega por correo habilita este equipo una sola vez. */

type Trouble = 'mail' | 'visitor' | 'daily' | 'network';

export const access = {
  stage: 'idle' as 'idle' | 'sending' | 'sent',
  trouble: null as Trouble | null,
  mail: '',
  /** qué pasó con el enlace del correo */
  link: null as 'opening' | 'ok' | 'old' | 'failed' | null,
};

export const allowed = (): boolean => !!device.get();

let code = '';

/** El código viaja en la parte de la dirección que el navegador no envía; aquí se cambia por una llave de este equipo. */
export async function openLink(given = code): Promise<void> {
  code = given;
  if (access.link === 'opening') return;
  // abrir otra vez el mismo correo no gasta otro lugar
  if (allowed() && (await verify(true))) {
    access.link = 'ok';
    return invalidate();
  }
  access.link = 'opening';
  invalidate();
  try {
    if (!api) throw new ApiFail('network');
    device.set(await api.openAccess(code));
    access.link = 'ok';
    access.stage = 'idle';
  } catch (e) {
    const why = (e as ApiFail).code;
    access.link = why === 'gone' || why === 'invalid' ? 'old' : 'failed';
  }
  invalidate();
}

let verified = false;

/** Una vez por visita. Solo una negativa explícita quita el permiso: sin conexión, el equipo sigue habilitado. */
export async function verify(again = false): Promise<boolean> {
  const key = device.get();
  if (!key || !api) return false;
  if (verified && !again) return true;
  verified = true;
  try {
    if (await api.checkAccess(key)) return true;
    if (device.get() === key) device.set(null);
    invalidate();
    return false;
  } catch {
    verified = false;
    return true;
  }
}

async function ask(job: string): Promise<void> {
  if (access.stage === 'sending') return;
  access.trouble = null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(access.mail.trim())) {
    access.trouble = 'mail';
    return invalidate();
  }
  access.stage = 'sending';
  invalidate();
  try {
    if (!api) throw new ApiFail('network');
    await api.askAccess(await mailPrint(access.mail), job);
    access.stage = 'sent';
  } catch (e) {
    const why = (e as ApiFail).code;
    access.stage = 'idle';
    access.trouble = why === 'visitor' || why === 'daily' ? why : 'network';
  }
  invalidate();
}

/** Lo que se ve en «Descargar» mientras el equipo no está habilitado. */
export function gate(job: string): Node[] {
  const t = dict(state.lang).access;
  if (access.stage === 'sent') {
    const again = () => {
      access.stage = 'idle';
      invalidate();
    };
    return [h('div', { role: 'status', class: 'sent' }, h('p', {}, t.sent(access.mail.trim())), h('p', { class: 'note' }, t.help)), button('mail-again', t.again, again, 'act wide')];
  }
  const busy = access.stage === 'sending';
  const bad = access.trouble;
  const submit = (e: Event) => {
    e.preventDefault();
    void ask(job);
  };
  return [
    h('p', { class: 'note' }, t.why),
    h(
      'form',
      { class: 'field', onsubmit: submit, novalidate: true },
      h(
        'label',
        {},
        h('span', {}, t.mail),
        h('input', {
          type: 'email',
          autocomplete: 'email',
          autocapitalize: 'none',
          spellcheck: 'false',
          maxlength: 254,
          value: access.mail,
          'data-k': 'mail',
          'aria-invalid': bad === 'mail' ? 'true' : undefined,
          'aria-describedby': bad ? 'mail-bad' : undefined,
          oninput: (e: Event) => (access.mail = (e.target as HTMLInputElement).value),
        }),
      ),
      h('button', { class: 'act solid', type: 'submit', disabled: busy, 'data-k': 'mail-send' }, busy ? t.sending : t.send),
    ),
    ...(bad ? [h('p', { class: 'warn', id: 'mail-bad', role: 'alert' }, t.trouble[bad])] : []),
  ];
}
