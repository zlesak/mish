// The screenshot script's declaration (scripts/docs/screenshots.config.mjs) and the guides agree: every picture a guide
// shows is one the script produces, so one command regenerates the guides' images after a UI change.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { DocsEntry, DocsGuide } from './guide';

const scripts = path.resolve(import.meta.dirname, '../../../../scripts/docs');
const load = async <T>(file: string) =>
  (await import(/* @vite-ignore */ pathToFileURL(path.join(scripts, file)).href)) as T;

interface Config {
  guides: Record<string, { user: string; themes?: string[]; shots: { name: string; steps: object[] }[] }>;
}
interface Script {
  selectGuides: (only?: string) => string[];
  shotFile: (guide: string, shot: string, theme: string) => string;
  imageDir: (id: string, manifests?: { public: { id: string }[]; role: { id: string }[] }) => string;
  PUBLIC_IMG: string;
  ROLE_IMG: string;
}
const publicDir = path.resolve(import.meta.dirname, '../../public/docs');
const storeDir = path.resolve(import.meta.dirname, '../../../api/guides');
const readJson = <T>(file: string) => JSON.parse(readFileSync(path.join(publicDir, file), 'utf8')) as T;
const readStore = <T>(file: string) => JSON.parse(readFileSync(path.join(storeDir, file), 'utf8')) as T;

describe('docs screenshots', () => {
  it('every image of a written guide is produced by a shot of the config, in the theme the guide uses', async () => {
    const { guides } = await load<Config>('screenshots.config.mjs');
    const { shotFile } = await load<Script>('capture-screenshots.mjs');
    const produced = new Set(
      Object.entries(guides).flatMap(([id, g]) =>
        g.shots.flatMap((s) => (g.themes ?? ['light', 'dark']).map((theme) => shotFile(id, s.name, theme))),
      ),
    );
    const images = (entries: DocsEntry[], read: (file: string) => DocsGuide, prefix: string) =>
      entries
        .filter((e) => e.status === 'ready')
        .flatMap((e) => read(`${e.id}.json`).blocks)
        .flatMap((b) => (b.type === 'image' ? [b.data.file.url.replace(prefix, '')] : []));
    const used = [
      ...images(readJson<DocsEntry[]>('index.json'), readJson, '/docs/img/'),
      ...images(readStore<DocsEntry[]>('index.json'), readStore, '/api/docs/images/'),
    ];
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((file) => !produced.has(file))).toEqual([]);
  });

  it('every configured guide is in the manifest, and light and dark get different file names', async () => {
    const { guides } = await load<Config>('screenshots.config.mjs');
    const { selectGuides, shotFile } = await load<Script>('capture-screenshots.mjs');
    const ids = [...readJson<DocsEntry[]>('index.json'), ...readStore<DocsEntry[]>('index.json')].map((e) => e.id);
    expect(Object.keys(guides).filter((id) => !ids.includes(id))).toEqual([]);
    expect(selectGuides()).toEqual(Object.keys(guides));
    expect(selectGuides('chapter-find')).toEqual(['chapter-find']);
    expect(() => selectGuides('nope')).toThrow(/unknown guide/);
    expect(shotFile('g', 's', 'light')).toBe('g-s.webp');
    expect(shotFile('g', 's', 'dark')).toBe('g-s-dark.webp');
  });

  it('M2-14a: pictures of a role guide go to the API store, never to the public folder', async () => {
    const { imageDir, PUBLIC_IMG, ROLE_IMG } = await load<Script>('capture-screenshots.mjs');
    const manifests = { public: [{ id: 'chapter-find' }], role: [{ id: 'model-create' }] };
    expect(imageDir('chapter-find', manifests)).toBe(PUBLIC_IMG);
    expect(imageDir('model-create', manifests)).toBe(ROLE_IMG);
    expect(ROLE_IMG).toBe('apps/api/guides/img');
    expect(() => imageDir('nope', manifests)).toThrow(/neither/);
    // The real manifests: every configured guide has a home.
    const { guides } = await load<Config>('screenshots.config.mjs');
    for (const id of Object.keys(guides)) expect(() => imageDir(id)).not.toThrow();
  });
});
