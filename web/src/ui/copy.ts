import { dict } from '../i18n';
import { h } from './dom';
import { button } from './parts';
import { invalidate, state } from './state';

/** resultado del último copiado, por botón */
const done = new Map<string, 'copied' | { text: string }>();

export async function copy(key: string, text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    done.set(key, 'copied');
  } catch {
    done.set(key, { text });
  }
  invalidate();
  setTimeout(() => {
    if (done.get(key) !== 'copied') return;
    done.delete(key);
    invalidate();
  }, 4000);
}

/** Copia y lo dice; si el navegador no deja, muestra el texto para copiarlo a mano. */
export function copyButton(key: string, label: string, text: string, cls = 'act wide'): Node[] {
  const t = dict(state.lang);
  const r = done.get(key);
  return [
    button(key, r === 'copied' ? t.copied : label, () => void copy(key, text), cls),
    h('span', { class: 'sr', role: 'status' }, r === 'copied' ? t.copied : ''),
    ...(r && r !== 'copied' ? [h('p', { class: 'note' }, t.copyManual), h('textarea', { readonly: true, rows: 3, 'data-k': `${key}-text` }, r.text)] : []),
  ];
}
