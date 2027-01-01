// The screenshot script's declaration (scripts/docs/screenshots.config.mjs) and the guides agree: every picture a guide
// shows is one the script produces, so one command regenerates the guides' images after a UI change.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { DocsEntry, DocsGuide } from '../../src/docs/guide';

/** Role guides always reference their images by URL (v1.1 image blocks may also carry an id, R58). */
const urlOf = (file: { url: string } | { imageId: string }): string => ('url' in file ? file.url : '');

const scripts = path.resolve(import.meta.dirname, '../../../../scripts/docs');
const load = async <T>(file: string) =>
  (await import(/* @vite-ignore */ pathToFileURL(path.join(scripts, file)).href)) as T;

interface Config {
  guides: Record<
    string,
    {
      user: string;
      themes?: string[];
      shots: { name: string; steps: object[]; region?: { selector: string; padding?: number; until?: string } }[];
    }
  >;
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
  areaColor: (csv: string, area: string) => string;
  letterFor: (attempt: unknown, color: string) => string;
  clipAround: (
    rect: { x: number; y: number; w: number; h: number; pw: number; ph: number },
    padding: number,
  ) => { x: number; y: number; width: number; height: number };
}
const publicDir = path.resolve(import.meta.dirname, '../../public/docs');
const storeDir = path.resolve(import.meta.dirname, '../../../api/guides');
const readJson = <T>(file: string) => JSON.parse(readFileSync(path.join(publicDir, file), 'utf8')) as T;
const readStore = <T>(file: string) => JSON.parse(readFileSync(path.join(storeDir, file), 'utf8')) as T;

/** Width and height from the header of a WebP file (lossy, lossless or extended). */
function webpSize(file: Buffer): [number, number] {
  const kind = file.toString('ascii', 12, 16);
  if (kind === 'VP8X') return [file.readUIntLE(24, 3) + 1, file.readUIntLE(27, 3) + 1];
  if (kind === 'VP8L') {
    const bits = file.readUInt32LE(21);
    return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
  }
  return [file.readUInt16LE(26) & 0x3fff, file.readUInt16LE(28) & 0x3fff];
}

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

  // #992: a picture is shown at most at its real size, and its box is there before it loads.
  it('every image of a written guide states the size of its file', () => {
    const store = [
      { dir: publicDir, entries: readJson<DocsEntry[]>('index.json'), read: readJson },
      { dir: storeDir, entries: readStore<DocsEntry[]>('index.json'), read: readStore },
    ];
    const wrong = store.flatMap(({ dir, entries, read }) =>
      entries
        .filter((e) => e.status === 'ready')
        .flatMap((e) => read<DocsGuide>(`${e.id}.json`).blocks)
        .flatMap((b) => {
          if (b.type !== 'image') return [];
          const name = path.basename(urlOf(b.data.file));
          const [width, height] = webpSize(readFileSync(path.join(dir, 'img', name)));
          return b.data.width === width && b.data.height === height ? [] : [`${name}: ${width} x ${height}`];
        }),
    );
    expect(wrong).toEqual([]);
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
    // #488: the letter of an area in a texture question.
    expect(stepProblems({ chooseLetter: { area: 'caput femoris', csv: 'femur.1001-parts1.csv' } })).toEqual([]);
    expect(stepProblems({ chooseLetter: { area: 'caput femoris' } })).toEqual([expect.stringContaining('chooseLetter')]);
    expect(stepProblems({ chooseLetter: { area: 'x', csv: '../x.csv' } })).toEqual([
      expect.stringContaining('chooseLetter'),
    ]);
  });

  it('#488: a padded region keeps a margin of the page around the part, within the page', async () => {
    const { clipAround } = await load<Script>('capture-screenshots.mjs');
    // A part at the page's left edge, taller than the window: the clip starts at 0 and keeps its whole height.
    expect(clipAround({ x: 0, y: 900.4, w: 1152, h: 815, pw: 1280, ph: 3000 }, 16)).toEqual({
      x: 0,
      y: 884,
      width: 1168,
      height: 848,
    });
    // At the page's bottom right corner the clip ends there.
    expect(clipAround({ x: 1200, y: 2950, w: 80, h: 50, pw: 1280, ph: 3000 }, 16)).toEqual({
      x: 1184,
      y: 2934,
      width: 96,
      height: 66,
    });
    const { guides } = await load<Config>('screenshots.config.mjs');
    const paddings = Object.values(guides).flatMap((g) => g.shots.flatMap((s) => s.region?.padding ?? []));
    expect(paddings.length).toBeGreaterThan(0);
    expect(paddings.every((p) => Number.isInteger(p) && p > 0 && p <= 48)).toBe(true);
  });

  it('#488: chooseLetter takes the letter whose colour the area has in the CSV, from the attempt the page loaded', async () => {
    const { areaColor, letterFor } = await load<Script>('capture-screenshots.mjs');
    const csv = '#FF0000;caput femoris\r\n#00ff00;collum femoris\n';
    expect(areaColor(csv, 'caput femoris')).toBe('#ff0000');
    expect(areaColor(csv, 'collum femoris')).toBe('#00ff00');
    expect(() => areaColor(csv, 'caput')).toThrow(/no area caput/);
    const attempt = {
      questions: [
        { type: 'SINGLE_CHOICE', options: [] },
        {
          type: 'TEXTURE_CLICK',
          letters: [
            { letter: 'A', color: '#00FF00' },
            { letter: 'B', color: '#0000ff' },
            { letter: 'C', color: '#ff0000' },
          ],
        },
      ],
    };
    expect(letterFor(attempt, '#ff0000')).toBe('C');
    expect(letterFor(attempt, '#00ff00')).toBe('A');
    expect(() => letterFor(attempt, '#123456')).toThrow(/0 letters/);
    expect(() => letterFor(undefined, '#ff0000')).toThrow(/0 letters/);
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
