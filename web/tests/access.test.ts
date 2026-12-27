import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApi } from '../src/lib/api';
import { mailPrint } from '../src/lib/crypto';
import { device } from '../src/lib/mine';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('descargas autorizadas', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('la huella del correo es la que calcula pipeline/accesos.py', async () => {
    const want = 'd94851d29891dd6ad2df7f79a69e22d12a1a6882f483751ac1d8e179f3a4ae65';
    expect(await mailPrint('persona@ejemplo.org')).toBe(want);
    expect(await mailPrint('  Persona@Ejemplo.ORG ')).toBe(want);
  });

  it('pedir, abrir y comprobar', async () => {
    const calls: [string, RequestInit][] = [];
    const replies = [json({ ok: true }, 202), json({ key: 'k' }, 201), json({ ok: true }), json({ ok: false })];
    vi.stubGlobal('fetch', async (u: URL, init: RequestInit) => (calls.push([u.pathname, init]), replies.shift()!));
    const api = createApi('https://buzon.example');
    await api.askAccess('a'.repeat(64), 'trabajo');
    expect(await api.openAccess('codigo')).toBe('k');
    expect(await api.checkAccess('k')).toBe(true);
    expect(await api.checkAccess('k')).toBe(false);
    expect(calls.map((c) => c[0])).toEqual(['/v1/access', '/v1/access/open', '/v1/access/check', '/v1/access/check']);
    expect(JSON.parse(calls[0][1].body as string)).toEqual({ mail: 'a'.repeat(64), job: 'trabajo' });
    // sin cabeceras propias el navegador no hace la consulta previa
    for (const [, init] of calls) expect(init.headers).toBeUndefined();
  });

  it('una falla de red no se confunde con una negativa', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('sin red');
    });
    await expect(createApi('https://buzon.example').checkAccess('k')).rejects.toMatchObject({ code: 'network' });
  });

  it('sin almacenamiento la llave dura lo que la pestaña', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('lleno');
      },
      removeItem: () => undefined,
    });
    expect(device.get()).toBeNull();
    device.set('k');
    expect(device.get()).toBe('k');
    device.set(null);
    expect(device.get()).toBeNull();
  });
});
