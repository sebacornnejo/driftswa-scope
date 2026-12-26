import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NewJob } from '../src/contract';
import { ApiFail, createApi } from '../src/lib/api';
import { makeLock, newOwner, openLock, unseal, WrongPass } from '../src/lib/crypto';

const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('cifrado', () => {
  // generado con hashlib.pbkdf2_hmac y AESGCM de cryptography
  const pass = 'contraseña del barco é';
  const salt = 'AAECAwQFBgcICQoLDA0ODw==';
  const raw = bytes('ZGVmZ2hpamtsbW5vQ+Lo+0cqacG3mKMyLVPWKvj7GdnhxouIoNtQrjPuAMY=');

  it('abre lo que cifra Python, con la contraseña normalizada', async () => {
    const key = await openLock(pass.normalize('NFD'), salt);
    expect(new TextDecoder().decode(await unseal(key, 'abc123', 'summary', raw))).toBe('posición 42° S');
    await expect(unseal(key, 'abc123', 'tracks', raw)).rejects.toBeInstanceOf(WrongPass);
    await expect(unseal(key, 'abc123', 'summary', raw.subarray(0, 20))).rejects.toThrow(/truncado/);
    await expect(unseal(await openLock('otra', salt), 'abc123', 'summary', raw)).rejects.toBeInstanceOf(WrongPass);
  });

  it('la clave que se envía es la derivada en Python', async () => {
    const spy = vi.spyOn(crypto, 'getRandomValues').mockImplementationOnce((a) => {
      (a as Uint8Array).set(bytes(salt));
      return a;
    });
    expect(await makeLock(pass)).toEqual({ salt, key: 'p/zTmf4K1hQbG4tTlOakrR+REJHNXsAz0Zq9xYP3qG4=' });
    spy.mockRestore();
  });

  it('el secreto del dueño y su huella', async () => {
    const { secret, hash } = await newOwner();
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
    expect(hash).toBe(Buffer.from(digest).toString('hex'));
  });
});

describe('buzón', () => {
  const api = createApi('https://ejemplo.invalid/v1/');
  const job = { owner: 'abc' } as NewJob;
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const stub = (...answers: (Response | Error)[]) => {
    const fetch = vi.fn(async (_url: URL, _init: RequestInit) => {
      const a = answers.length > 1 ? answers.shift()! : answers[0];
      if (a instanceof Error) throw a;
      return a.clone();
    });
    vi.stubGlobal('fetch', fetch);
    return fetch;
  };

  it('reenvía el mismo pedido ante un corte o un 503', async () => {
    const fetch = stub(new TypeError('red'), json({ error: 'unavailable' }, 503), json({ id: 'j1' }, 201));
    const got = api.submit(job);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await got).toEqual({ id: 'j1' });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(new Set(fetch.mock.calls.map((c) => c[1].body)).size).toBe(1);
    expect(fetch.mock.calls[0][0].href).toBe('https://ejemplo.invalid/v1/jobs');
    expect(fetch.mock.calls[0][1].credentials).toBe('omit');
  });

  it('un rechazo no se reintenta y conserva el código', async () => {
    const fetch = stub(json({ error: 'daily' }, 429));
    await expect(api.submit(job)).rejects.toMatchObject({ code: 'daily' });
    expect(fetch).toHaveBeenCalledTimes(1);
    stub(json({ error: 'gone' }, 404));
    await expect(api.job('x')).rejects.toMatchObject({ code: 'gone' });
  });

  it('un envío sin respuesta termina en falla de red', async () => {
    const fetch = vi.fn(() => new Promise<Response>(() => undefined));
    vi.stubGlobal('fetch', fetch);
    const got = expect(api.submit(job)).rejects.toBeInstanceOf(ApiFail);
    await vi.advanceTimersByTimeAsync(300_000);
    await got;
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('borrar: si el primer intento llegó, el 404 siguiente vale', async () => {
    stub(new TypeError('red'), json({ error: 'gone' }, 404));
    const got = api.remove('j1', 's');
    await vi.advanceTimersByTimeAsync(5000);
    await expect(got).resolves.toBeUndefined();
  });

  it('baja una parte avisando cuánto lleva', async () => {
    stub(new TypeError('red'), new Response(new Uint8Array([1, 2, 3])));
    const seen: number[] = [];
    const got = api.part('j1', 'tracks', (n) => seen.push(n));
    await vi.advanceTimersByTimeAsync(5000);
    expect([...(await got)]).toEqual([1, 2, 3]);
    expect(seen.at(-1)).toBe(3);
  });
});
