// Minimal static server for the release (stand-in for nginx): gzip for text assets, SPA fallback, no caching
// (no-store keeps every request visible in the network log, which the "three once" check relies on).
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGzip } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../release');
const port = Number(process.env.PORT ?? 4310);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.obj': 'text/plain; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};
// Models and textures are NOT compressed (they will come from the API/GridFS; JPG and GLB barely compress anyway).
const gzipExt = new Set(['.html', '.js', '.css', '.json', '.svg']);

createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  let file = normalize(join(root, decodeURIComponent(url.pathname)));
  if (!file.startsWith(root)) return res.writeHead(403).end();
  if (!existsSync(file) || statSync(file).isDirectory()) {
    if (extname(url.pathname)) return res.writeHead(404).end('not found');
    file = join(root, 'index.html'); // SPA fallback
  }
  const ext = extname(file);
  const headers = { 'content-type': types[ext] ?? 'application/octet-stream', 'cache-control': 'no-store' };
  const gzip = gzipExt.has(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
  if (gzip) {
    res.writeHead(200, { ...headers, 'content-encoding': 'gzip', vary: 'accept-encoding' });
    createReadStream(file).pipe(createGzip({ level: 6 })).pipe(res);
  } else {
    res.writeHead(200, { ...headers, 'content-length': statSync(file).size });
    createReadStream(file).pipe(res);
  }
}).listen(port, () => console.log(`release served at http://localhost:${port}`));
