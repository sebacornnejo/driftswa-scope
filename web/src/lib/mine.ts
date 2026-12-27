/** Pedidos hechos desde este navegador y borrador en curso. Sin almacenamiento, dura lo que la pestaña. */

export interface Mine {
  id: string;
  name: string;
  /** permite borrar el pedido */
  secret: string;
  /** ISO UTC */
  created: string;
  locked?: boolean;
}

const KEY = 'driftswa-mine';
const DRAFT = 'driftswa-draft';
const PASS = 'driftswa-pass:';
export const DEVICE = 'driftswa-device';
const MAX = 200;

/** lo que no se pudo escribir (modo privado, cupo lleno) */
const memory = new Map<string, string>();

type Area = 'localStorage' | 'sessionStorage';

function read(key: string, area: Area = 'localStorage'): string | null {
  const kept = memory.get(key);
  if (kept !== undefined) return kept;
  try {
    return globalThis[area].getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null, area: Area = 'localStorage'): void {
  memory.delete(key);
  try {
    if (value === null) globalThis[area].removeItem(key);
    else globalThis[area].setItem(key, value);
  } catch {
    // vacío tapa un valor viejo que quedó guardado
    memory.set(key, value ?? '');
  }
}

function parsed(text: string | null): unknown {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

const valid = (m: unknown): m is Mine => {
  const x = m as Mine | null;
  return !!x && typeof x.id === 'string' && typeof x.secret === 'string' && typeof x.name === 'string';
};

/** del más nuevo al más viejo */
export function list(): Mine[] {
  const all = parsed(read(KEY));
  return Array.isArray(all) ? all.filter(valid) : [];
}

export function add(m: Mine): void {
  write(KEY, JSON.stringify([m, ...list().filter((x) => x.id !== m.id)].slice(0, MAX)));
}

export function remove(id: string): void {
  write(KEY, JSON.stringify(list().filter((x) => x.id !== id)));
  pass.set(id, null);
}

export const draft = {
  get: <T = unknown>(): T | null => parsed(read(DRAFT)) as T | null,
  set: (value: unknown): void => write(DRAFT, value == null ? null : JSON.stringify(value)),
};

/** Llave que habilita las descargas en este equipo. */
export const device = {
  get: (): string | null => read(DEVICE) || null,
  set: (value: string | null): void => write(DEVICE, value),
};

/** Contraseña recordada de un pedido cerrado: solo en sessionStorage, se olvida al cerrar la pestaña. */
export const pass = {
  get: (id: string): string | null => read(PASS + id, 'sessionStorage') || null,
  set: (id: string, value: string | null): void => write(PASS + id, value, 'sessionStorage'),
};
