// Static server for an assembled release (stand-in for nginx in e2e): SPA fallback like nginx's `try_files … /index.html`,
// a missing hashed file is a 404, and every page carries the production Content-Security-Policy read from
// infra/nginx/snippets/headers-page.conf (the shell's index.html, also as the SPA fallback: headers-document.conf, like
// nginx's location = /index.html), so the e2e run fails on anything the CSP would block (inline styles, external fonts).
// With MISH_LANDING_SCAN set, `/landing/scan/` is served from that folder: the landing page's scan is not part of the
// release (apps/shell/src/landing/scan.ts).
// Usage: node tools/mf-config/src/serve.ts <port> <release dir>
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

/**
 * The CSP of the HTML documents (nginx `location /`): the page policy plus 'wasm-unsafe-eval' for the Meshopt decoder of
 * converted models (M2-12). Every other file keeps productionCsp(), as in nginx.
 */
export const documentCsp = (): string =>
  productionCsp(path.join(repoRoot, 'infra/nginx/snippets/headers-document.conf'));

/** Path of the shell's sign-in callback page and its script: the one page the app frames (@mish/auth, R16). */
export const AUTH_CALLBACK = /^\/auth-callback\.(html|js)$/;

/** CSP of the callback location in the nginx template (frame-ancestors 'self' there only). */
export function callbackCsp(template = path.join(repoRoot, 'infra/nginx/templates/default.conf.template')): string {
  const block = /location ~ \^\/auth-callback[^{]*\{([^}]*)\}/.exec(readFileSync(template, 'utf8'))?.[1];
  const match = block && /add_header Content-Security-Policy "([^"]+)"/.exec(block);
  if (!match?.[1]) throw new Error(`no auth-callback location with a Content-Security-Policy in ${template}`);
  return match[1];
}

/**
 * Which policy nginx gives a response (infra/nginx/templates/default.conf.template): the sign-in callback its own, the
 * shell's document (`location = /index.html`, reached by `/` and every client route through the fallback) the document
 * policy with 'wasm-unsafe-eval', every other file, root files like page-init.js and mf-manifest.json included, the
 * page policy (DEVCR-M2-12 MAJOR-2: by what is served, not by the extension).
 */
export function policyFor(pathname: string, servedFile: string, root: string): 'callback' | 'document' | 'page' {
  if (AUTH_CALLBACK.test(pathname)) return 'callback';
  return path.resolve(servedFile) === path.join(path.resolve(root), 'index.html') ? 'document' : 'page';
}

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.glb': 'model/gltf-binary',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  // The icon set of the shell (#254); nginx's mime.types says the same.
  '.png': 'image/png',
  '.ico': 'image/vnd.microsoft.icon',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

if (import.meta.main) {
  const port = Number(process.argv[2] ?? 6010);
  const root = path.resolve(process.argv[3] ?? path.join(repoRoot, 'release/current'));
  const csp = productionCsp();
  const htmlCsp = documentCsp();
  const authCallbackCsp = callbackCsp();
  const scan = process.env['MISH_LANDING_SCAN'];
  createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    let file = path.join(root, decodeURIComponent(url.pathname));
    const scanName = /^\/landing\/scan\/([\w-]+\.(?:glb|webp))$/.exec(url.pathname)?.[1];
    if (scan && scanName) file = path.resolve(scan, scanName);
    else if (!file.startsWith(root)) {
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
      // Like nginx: /static/ and /remotes/ are files or 404; everything else is a route of the SPA. /api and /auth
      // (Keycloak) are proxied by nginx and absent here: 404, as if the upstream were down, never the SPA page.
      if (/^\/(static|remotes|api|auth)\//.test(url.pathname) || path.extname(url.pathname)) {
        res.writeHead(404).end();
        return;
      }
      file = path.join(root, 'index.html');
    }
    res.writeHead(200, {
      'content-type': types[path.extname(file)] ?? 'application/octet-stream',
      'content-security-policy': { callback: authCallbackCsp, document: htmlCsp, page: csp }[
        policyFor(url.pathname, file, root)
      ],
      'cache-control': 'no-store',
    });
    createReadStream(file).pipe(res);
  }).listen(port, '127.0.0.1', () => console.log(`${root} on http://127.0.0.1:${port}`));
}
