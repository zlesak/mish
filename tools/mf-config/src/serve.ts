// Static server for an assembled release (stand-in for nginx in e2e): SPA fallback like nginx's `try_files … /index.html`,
// a missing hashed file is a 404, and every page carries the production Content-Security-Policy read from
// infra/nginx/snippets/headers-page.conf, so the e2e run fails on anything the CSP would block (inline styles,
// external fonts). Usage: node tools/mf-config/src/serve.ts <port> <release dir>
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { repoRoot } from './release-layout.ts';

/** The CSP value of the nginx snippet (one source of the policy). */
export function productionCsp(snippet = path.join(repoRoot, 'infra/nginx/snippets/headers-page.conf')): string {
  const match = /add_header Content-Security-Policy "([^"]+)"/.exec(readFileSync(snippet, 'utf8'));
  if (!match?.[1]) throw new Error(`no Content-Security-Policy in ${snippet}`);
  return match[1];
}

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.glb': 'model/gltf-binary',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
};

if (import.meta.main) {
  const port = Number(process.argv[2] ?? 6010);
  const root = path.resolve(process.argv[3] ?? path.join(repoRoot, 'release/current'));
  const csp = productionCsp();
  createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    let file = path.join(root, decodeURIComponent(url.pathname));
    if (!file.startsWith(root)) {
      res.writeHead(403).end();
      return;
    }
    const isFile = (candidate: string) => {
      try {
        return statSync(candidate).isFile();
      } catch {
        return false;
      }
    };
    if (!isFile(file)) {
      // Like nginx: /static/ and /remotes/ are files or 404; everything else is a route of the SPA.
      if (/^\/(static|remotes)\//.test(url.pathname) || path.extname(url.pathname)) {
        res.writeHead(404).end();
        return;
      }
      file = path.join(root, 'index.html');
    }
    res.writeHead(200, {
      'content-type': types[path.extname(file)] ?? 'application/octet-stream',
      'content-security-policy': csp,
      'cache-control': 'no-store',
    });
    createReadStream(file).pipe(res);
  }).listen(port, '127.0.0.1', () => console.log(`${root} on http://127.0.0.1:${port}`));
}
