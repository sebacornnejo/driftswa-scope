/** Dirección del buzón. Vacía si la web se armó sin VITE_API: se avisa y el resto funciona igual. */
export const API: string = import.meta.env.VITE_API ?? (import.meta.env.DEV ? 'http://127.0.0.1:5195' : '');

/** Campos diarios que publica dySWA Scope en el mismo dominio; en desarrollo los sirve dev-data.ts. */
export const DYSWA = '/dyswa-scope/';
