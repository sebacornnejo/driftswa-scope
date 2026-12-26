import { resolve } from 'node:path';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { devData } from './dev-data';

const LOCAL_API = 'http://127.0.0.1:5195';

/** La política de seguridad solo deja conectar con esta web y con el buzón. */
function csp(api: string): Plugin {
  const connect = ["'self'", api && new URL(api).origin].filter(Boolean).join(' ');
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${connect}`,
    "worker-src 'self' blob:",
    "child-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
  return { name: 'csp', transformIndexHtml: { order: 'pre', handler: (html) => html.replace('%CSP%', policy) } };
}

// Rutas relativas: la app vive en una subcarpeta y también debe abrir en un servidor local.
export default defineConfig(({ mode, command }) => ({
  base: './',
  plugins: [
    csp(loadEnv(mode, __dirname).VITE_API ?? (command === 'serve' && mode === 'development' ? LOCAL_API : '')),
    process.env.DATOS ? devData(resolve(process.env.DATOS)) : null,
  ],
  build: {
    target: 'es2020',
    assetsInlineLimit: 2048,
    chunkSizeWarningLimit: 1200,
    rollupOptions: { output: { manualChunks: { mapa: ['maplibre-gl'] } } },
  },
}));
