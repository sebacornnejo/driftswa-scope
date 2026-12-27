import type { PartKey } from '../contract';

export class WrongPass extends Error {
  constructor() {
    super('contraseña incorrecta');
    this.name = 'WrongPass';
  }
}

const ROUNDS = 310_000;
const NONCE = 12;
const TAG = 16;

const utf8 = new TextEncoder();
const base64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

async function derive(pass: string, salt: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const material = await crypto.subtle.importKey('raw', utf8.encode(pass.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
  const params = { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: ROUNDS };
  return new Uint8Array(await crypto.subtle.deriveBits(params, material, 256));
}

export async function makeLock(pass: string): Promise<{ salt: string; key: string }> {
  const salt = random(16);
  return { salt: base64(salt), key: base64(await derive(pass, salt)) };
}

export async function openLock(pass: string, salt: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', await derive(pass, fromBase64(salt)), 'AES-GCM', false, ['decrypt']);
}

export async function unseal(key: CryptoKey, id: string, part: PartKey, raw: Uint8Array): Promise<Uint8Array> {
  if (raw.length < NONCE + TAG) throw new Error(`${part}: archivo truncado`);
  const params = { name: 'AES-GCM', iv: raw.subarray(0, NONCE) as BufferSource, additionalData: utf8.encode(`${id}/${part}`) };
  try {
    return new Uint8Array(await crypto.subtle.decrypt(params, key, raw.subarray(NONCE) as BufferSource));
  } catch (e) {
    if ((e as Error).name === 'OperationError') throw new WrongPass();
    throw e;
  }
}

/** Lo único que sale del equipo cuando alguien escribe su correo. El servidor de cálculo hace la misma cuenta con su lista. */
export async function mailPrint(mail: string): Promise<string> {
  const text = `driftswa-descargas|${mail.normalize('NFKC').trim().toLowerCase()}`;
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(text))));
}

/** El secreto viaja en la cabecera X-Owner; el buzón guarda solo su huella. */
export async function newOwner(): Promise<{ secret: string; hash: string }> {
  const secret = hex(random(32));
  return { secret, hash: hex(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(secret)))) };
}
