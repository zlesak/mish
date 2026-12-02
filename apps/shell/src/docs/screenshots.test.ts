// The screenshot script's declaration (scripts/docs/screenshots.config.mjs) and the guides agree: every picture a guide
// shows is one the script produces, so one command regenerates the guides' images after a UI change.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { DocsEntry, DocsGuide } from './guide';

/** Role guides always reference their images by URL (v1.1 image blocks may also carry an id, R58). */
const urlOf = (file: { url: string } | { imageId: string }): string => ('url' in file ? file.url : '');

const scripts = path.resolve(import.meta.dirname, '../../../../scripts/docs');
const load = async <T>(file: string) =>
  (await import(/* @vite-ignore */ pathToFileURL(path.join(scripts, file)).href)) as T;

interface Config {
  guides: Record<string, { user: string; themes?: string[]; shots: { name: string; steps: object[] }[] }>;
}
interface Script {
  stepProblems: (step: unknown) => string[];
  uploadFiles: (upload: { files?: string[]; inline?: { name: string; text: string }[] }) => {
    name: string;
    mimeType: string;
    buffer: Buffer;
  }[];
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
        .flatMap((b) => (b.type === 'image' ? [urlOf(b.data.file).replace(prefix, '')] : []));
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

  it('M2-14c: every step of the config is one the script can replay (files to upload exist)', async () => {
    const { guides } = await load<Config>('screenshots.config.mjs');
    const { stepProblems } = await load<Script>('capture-screenshots.mjs');
    const problems = Object.entries(guides).flatMap(([id, g]) =>
      g.shots.flatMap((shot) =>
        shot.steps.flatMap((step) => stepProblems(step).map((p) => `${id}/${shot.name}: ${p}`)),
      ),
    );
    expect(problems).toEqual([]);
  });

  it('M2-14c: the step check refuses an unknown step, a missing upload file, a bad wait and an empty upload', async () => {
    const { stepProblems } = await load<Script>('capture-screenshots.mjs');
    expect(stepProblems({ hover: 'x' })).toEqual([expect.stringContaining('unknown step')]);
    expect(stepProblems({ goto: '/a', wait: 5 })).toEqual([expect.stringContaining('unknown step')]);
    expect(stepProblems({ upload: { files: ['e2e/fixtures/models/nope.obj'] } })).toEqual([
      expect.stringContaining('no such file'),
    ]);
    expect(stepProblems({ upload: {} })).toEqual([expect.stringContaining('needs files')]);
    expect(stepProblems({ upload: { inline: [{ name: 'a.csv' }] } })).toEqual([expect.stringContaining('inline')]);
    expect(stepProblems({ wait: 60_000 })).toEqual([expect.stringContaining('wait')]);
    expect(stepProblems({ click: { role: 'button' } })).toEqual([expect.stringContaining('click')]);
    expect(stepProblems({ waitForCount: { text: 'bez virů' } })).toEqual([expect.stringContaining('waitForCount')]);
    expect(stepProblems({ select: { label: 'Typ' } })).toEqual([expect.stringContaining('select')]);
    expect(stepProblems({ select: { label: 'Typ', option: 'Přiřazování' } })).toEqual([]);
    expect(stepProblems({ goto: '/chapters' })).toEqual([]);
    // V11-11: another persona and the network.
    expect(stepProblems({ signInAs: 'bart' })).toEqual([]);
    expect(stepProblems({ signInAs: '../x' })).toEqual([expect.stringContaining('signInAs')]);
    expect(stepProblems({ offline: true })).toEqual([]);
    expect(stepProblems({ offline: 'yes' })).toEqual([expect.stringContaining('offline')]);
  });

  it('M2-14c: an upload step gives the page repository files and inline text files with their types', async () => {
    const { uploadFiles } = await load<Script>('capture-screenshots.mjs');
    const files = uploadFiles({
      files: ['e2e/fixtures/models/koule.obj', 'e2e/fixtures/models/koule.jpg'],
      inline: [{ name: 'koule-oblasti.csv', text: '#ff0000;Pól\n' }],
    });
    expect(files.map((f) => [f.name, f.mimeType])).toEqual([
      ['koule.obj', 'text/plain'],
      ['koule.jpg', 'image/jpeg'],
      ['koule-oblasti.csv', 'text/plain'],
    ]);
    expect(files[0]!.buffer.length).toBeGreaterThan(100);
    expect(files[2]!.buffer.toString()).toBe('#ff0000;Pól\n');
  });
});
