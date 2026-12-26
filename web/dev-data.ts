import { createReadStream, existsSync } from 'node:fs';
import { join, normalize } from 'node:path';
import type { Connect, Plugin } from 'vite';

const PREFIX = '/dyswa-scope/data/';

/** En desarrollo, los campos de dySWA Scope salen de la carpeta local que diga DATOS. En producción los sirve GitHub Pages. */
export function devData(root: string): Plugin {
  const serve: Connect.NextHandleFunction = (req, res, next) => {
    const path = (req.url ?? '').split('?')[0];
    if (!path.startsWith(PREFIX)) return next();
    const file = join(root, normalize(`/${path.slice(PREFIX.length)}`));
    if (!file.startsWith(root) || !existsSync(file)) {
      res.statusCode = 404;
      return res.end();
    }
    res.setHeader('Content-Type', file.endsWith('.json') ? 'application/json' : 'application/octet-stream');
    createReadStream(file).pipe(res);
  };
  return {
    name: 'dev-data',
    configureServer: (s) => void s.middlewares.use(serve),
    configurePreviewServer: (s) => void s.middlewares.use(serve),
  };
}
