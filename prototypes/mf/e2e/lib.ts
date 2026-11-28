import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const RELEASE = join(ROOT, 'release');
export const RESULTS = join(ROOT, 'results');

/** nfr.md "Referenční síť" */
export const NETWORK = {
  lcp: { name: '10 Mbit/s, 40 ms RTT', downloadMbit: 10, uploadMbit: 5, latencyMs: 40 },
  model: { name: '50 Mbit/s, 20 ms RTT', downloadMbit: 50, uploadMbit: 10, latencyMs: 20 },
} as const;
export type NetworkProfile = (typeof NETWORK)[keyof typeof NETWORK];

export async function throttle(page: Page, p: NetworkProfile) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: p.latencyMs,
    downloadThroughput: (p.downloadMbit * 1_000_000) / 8,
    uploadThroughput: (p.uploadMbit * 1_000_000) / 8,
  });
  return cdp;
}

/** Collected in the page from the first byte: LCP, layout shifts, event timing (for INP). */
export const VITALS_INIT = () => {
  const v = ((window as any).__vitals = { lcp: [] as any[], cls: 0, shifts: [] as any[], events: [] as any[] });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries() as any[]) v.lcp.push({ t: e.startTime, size: e.size, el: e.element?.tagName + (e.element?.textContent ? ':' + e.element.textContent.slice(0, 40) : '') });
  }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries() as any[]) {
      if (!e.hadRecentInput) {
        v.cls += e.value;
        v.shifts.push({ t: e.startTime, value: e.value });
      }
    }
  }).observe({ type: 'layout-shift', buffered: true });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries() as any[]) if (e.interactionId) v.events.push({ name: e.name, duration: e.duration, t: e.startTime });
  }).observe({ type: 'event', buffered: true, durationThreshold: 16 } as PerformanceObserverInit);
};

export const percentile = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  // nearest-rank
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
};
export const round = (x: number, d = 0) => Math.round(x * 10 ** d) / 10 ** d;

export function writeResult(name: string, data: unknown) {
  mkdirSync(RESULTS, { recursive: true });
  writeFileSync(join(RESULTS, `${name}.json`), JSON.stringify({ measuredAt: new Date().toISOString(), ...(data as object) }, null, 2));
}

// ---- build manifest classification -------------------------------------------------------------

export type Bucket = 'shell' | 'singletons' | 'viewer+three' | 'remoteEntry' | 'remote' | 'other';
export interface FileInfo {
  app: string;
  bucket: Bucket;
  shared?: string;
}
const APPS = [
  { app: 'shell', base: '/' },
  { app: 'models', base: '/remotes/models/' },
  { app: 'chapters', base: '/remotes/chapters/' },
];
export const THREE_SHARED = new Set(['three', '@mish/3d-viewer']);

export function manifests() {
  return APPS.map(({ app, base }) => ({
    app,
    base,
    manifest: JSON.parse(readFileSync(join(RELEASE, base, 'mf-manifest.json'), 'utf8')),
  }));
}

/** url path -> which app and which budget row of nfr.md it counts against */
export function fileMap(): Map<string, FileInfo> {
  const map = new Map<string, FileInfo>();
  for (const { app, base, manifest } of manifests()) {
    for (const s of manifest.shared) {
      for (const f of [...s.assets.js.sync, ...s.assets.js.async]) {
        map.set(base + f, { app, bucket: THREE_SHARED.has(s.name) ? 'viewer+three' : 'singletons', shared: s.name });
      }
    }
    if (app !== 'shell') map.set(base + 'remoteEntry.js', { app, bucket: 'remoteEntry' });
  }
  return map;
}

export function classify(urlPath: string, map = fileMap()): FileInfo {
  const known = map.get(urlPath);
  if (known) return known;
  if (urlPath.startsWith('/remotes/models/')) return { app: 'models', bucket: 'remote' };
  if (urlPath.startsWith('/remotes/chapters/')) return { app: 'chapters', bucket: 'remote' };
  if (urlPath.startsWith('/static/')) return { app: 'shell', bucket: 'shell' };
  return { app: '-', bucket: 'other' };
}

export interface Download {
  path: string;
  type: string;
  status: number;
  encodedBytes: number;
}
/** Records every response with its encoded (on-the-wire, gzip) body size. */
export function recordDownloads(page: Page) {
  const list: Download[] = [];
  page.on('requestfinished', async (req) => {
    const res = await req.response();
    if (!res) return;
    const url = new URL(req.url());
    if (url.protocol === 'blob:' || url.protocol === 'data:') return;
    const sizes = await req.sizes();
    list.push({ path: url.pathname, type: req.resourceType(), status: res.status(), encodedBytes: sizes.responseBodySize });
  });
  return list;
}

/** url path -> packages whose modules the file contains (scripts/module-map.mjs, from Rspack stats) */
export function moduleMap(): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const { base } of APPS) {
    const m = JSON.parse(readFileSync(join(RELEASE, base, 'module-map.json'), 'utf8')) as Record<string, string[]>;
    for (const [f, pkgs] of Object.entries(m)) map.set(base + f, pkgs);
  }
  return map;
}
/** packages that must come from exactly one file set of one app (MF-01), incl. their private deps */
export const SINGLETON_PACKAGES = ['react', 'react-dom', 'scheduler', 'react-router', '@tanstack/react-query', '@tanstack/query-core', '@mish/ui', '@mish/3d-viewer', 'three', 'three/examples'];
