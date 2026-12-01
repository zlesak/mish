// @vitest-environment jsdom
import { act, cleanup, configure, getConfig, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useImperativeHandle } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../test/auth';
import { currentLocation, loadI18n, remote } from '../test/render';
import type { SceneViewProps } from './SceneView';

// The reader (#48, #50, R25, R39) over a fake API. The 3D viewer is replaced by a stand-in with the same props: it
// shows which model is active, reports the areas of the model and records highlightArea calls (the viewer's own
// behaviour is tested in @mish/3d-viewer).
const highlighted = vi.fn();
vi.mock('./SceneView', () => ({
  default: function SceneStub({ models, activeModelId, viewerRef, onAreas }: SceneViewProps) {
    const available = models.some((m) => m.id === activeModelId);
    useImperativeHandle(viewerRef, () => ({
      highlightArea: (...args: [string, string, string]) => (highlighted(...args), true),
    }));
    useEffect(
      () =>
        onAreas(activeModelId, available ? [{ textureId: 'mask', color: '#ff0000', label: 'Velký chocholík' }] : []),
      [activeModelId, available, onAreas],
    );
    return <p data-testid="scene">{available ? `model ${activeModelId}` : 'Model teď není dostupný'}</p>;
  },
}));

const h1 = (id: string, text: string) => ({ id, type: 'header', data: { text, level: 1 } });
const h2 = (id: string, text: string) => ({ id, type: 'header', data: { text, level: 2 } });
const p = (id: string, text: string) => ({ id, type: 'paragraph', data: { text } });
const area = (text: string) =>
  `<mark class="texture-link" data-model-id="femur" data-texture-id="mask" data-color="#ff0000">${text}</mark>`;

const chapter = {
  id: 'c1',
  name: 'Stehenní kost',
  version: 3,
  state: 'published',
  mainModelId: 'femur',
  modelIds: ['femur', 'tibia'],
  subchapterModels: [{ headingBlockId: 's3', modelId: 'tibia' }],
  content: {
    blocks: [
      h1('s1', 'Hlavice a krček'),
      p('p1', `Kulovitá hlavice. Na přechodu leží ${area('velký <b>cho</b>cholík')}.`),
      h2('s1a', 'Krček'),
      p('p1a', 'Krček nese hlavici.'),
      h1('s2', 'Tělo kosti'),
      p('p2', 'Tělo je prohnuté.'),
      h1('s3', 'Distální konec'),
      p('p3', 'Malý CHOCHOLIK tu není, jen hrboly.'),
    ],
  },
};

const IMAGE_OK = '665f1c2ab4a3e21f9c0d1e7a';
const IMAGE_GONE = '665f1c2ab4a3e21f9c0d1e7b';

let models: { id: string; name: string; model: { id: string } }[];
let chapterStatus = 200;
let batchStatus = 200;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  if (url.pathname === '/api/models/batch')
    return batchStatus === 200
      ? json(models.filter((m) => url.searchParams.getAll('ids').includes(m.id)))
      : json({ type: 'about:blank', title: 'Down', status: batchStatus, code: 'SERVICE_UNAVAILABLE' }, batchStatus);
  // "Ověřte si znalosti" (M3-10) asks for the quizzes of the chapter: none here, so no section (QuizSection.test.tsx).
  if (url.pathname === '/api/quizzes') return json({ elements: [], total: 0, page: 0, size: 20 });
  // R58: a stored image (only IMAGE_OK exists here); getChapterImage needs the token, the reader shows a blob: URL.
  if (url.pathname === `/api/chapters/images/${IMAGE_OK}`)
    return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { 'Content-Type': 'image/png' } });
  if (url.pathname === '/api/chapters/c1')
    return chapterStatus === 200
      ? json(chapter)
      : json({ type: 'about:blank', title: 'Not found', status: chapterStatus, code: 'NOT_FOUND' }, chapterStatus);
  return json({ type: 'about:blank', title: 'Not found', status: 404, code: 'NOT_FOUND' }, 404);
});

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`chapters:${key}`, options);

// CSS Custom Highlight API stand-in (jsdom has none): what the reader paints, by highlight name.
const painted = new Map<string, Range[]>();

beforeAll(async () => {
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  i18n = await loadI18n();
  // The reader is a lazy chunk; loaded here once, so the tests' waits measure the reader, not the module import.
  await import('./ChapterReader');
  vi.stubGlobal(
    'Highlight',
    class {
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    },
  );
  vi.stubGlobal('CSS', {
    highlights: {
      set: (name: string, highlight: { ranges: Range[] }) => painted.set(name, highlight.ranges),
      delete: (name: string) => painted.delete(name),
    },
  });
  vi.stubGlobal('fetch', fetchSpy);
  // The tests click and type at once; frames run immediately.
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 0));
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
  highlighted.mockClear();
  chapterStatus = 200;
  batchStatus = 200;
  painted.clear();
});

function open(path = '/chapters/c1') {
  models = [
    { id: 'femur', name: 'Stehenní kost', model: { id: 'f1' } },
    { id: 'tibia', name: 'Holenní kost', model: { id: 'f2' } },
  ];
  render(remote(i18n, path));
}

const shownText = () =>
  screen.getByRole('region', { name: /^Text:/ }).querySelector<HTMLElement>('section:not([hidden])')!;
const progress = () => screen.getByRole('navigation', { name: /Podkapitoly: / });

// The first render is cold code (hundreds of ms on a fast machine, seconds on a 2-core CI runner): done once here
// (own hook timeout 60 s), so the first test's timeout measures the page.
beforeAll(async () => {
  // Waits here may take seconds on a cold CI runner; the warm-up asserts nothing about speed.
  const previous = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: 30_000 });
  try {
    open();
    await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' });
    await screen.findByText('model femur');
    cleanup();
    fetchSpy.mockClear();
    highlighted.mockClear();
    painted.clear();
  } finally {
    configure({ asyncUtilTimeout: previous });
  }
}, 60_000);

describe('reading a chapter', () => {
  it('h1 is the chapter name; the first subchapter, its model, one request for the models (R25)', async () => {
    open();
    expect(await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' })).toBeTruthy();
    expect(within(shownText()).getByRole('heading', { level: 2 }).textContent).toBe('Hlavice a krček');
    expect(await screen.findByText('model femur')).toBeTruthy();
    const batch = fetchSpy.mock.calls
      .map(([u]) => new URL(String(u), 'https://app'))
      .filter((u) => u.pathname === '/api/models/batch');
    expect(batch).toHaveLength(1);
    expect(batch[0]!.searchParams.getAll('ids')).toEqual(['femur', 'tibia']);
    // Subchapters are the level-1 headings; the level-2 heading is not a step.
    expect(within(progress()).getAllByRole('button')).toHaveLength(3);
  });

  it('the progress bar moves to subchapter 3: URL ?podkapitola, its text, its model (CH-020)', async () => {
    open();
    await screen.findByText('model femur');
    await userEvent.click(within(progress()).getByRole('button', { name: '3. Distální konec' }));
    expect(currentLocation()).toBe('/chapters/c1?podkapitola=s3#text-kapitoly');
    expect(within(shownText()).getByRole('heading', { level: 2 }).textContent).toBe('Distální konec');
    expect(within(progress()).getByRole('button', { name: '3. Distální konec' }).getAttribute('aria-current')).toBe(
      'step',
    );
    expect(await screen.findByText('model tibia')).toBeTruthy();
    expect(screen.getByText(t('reader.progress.position', { current: 3, total: 3 }))).toBeTruthy();
  });

  it('a reload with ?podkapitola keeps the subchapter; an unknown one is the start without an error', async () => {
    open('/chapters/c1?podkapitola=s2');
    expect(await screen.findByText('Tělo je prohnuté.')).toBeTruthy();
    expect(shownText().textContent).toContain('Tělo kosti');
    cleanup();
    open('/chapters/c1?podkapitola=neni');
    await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' });
    expect(shownText().textContent).toContain('Hlavice a krček');
  });

  it('"Obsah kapitoly" lists the subchapters with their sections and moves to one', async () => {
    open();
    await screen.findByText('model femur');
    const toggle = screen.getByRole('button', { name: t('reader.toc.open') });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(toggle);
    expect(screen.getByRole('button', { name: t('reader.toc.close') }).getAttribute('aria-expanded')).toBe('true');
    const list = screen.getByRole('list', { name: t('reader.toc.list') });
    expect(within(list).getByRole('link', { name: 'Krček' })).toBeTruthy();
    await userEvent.click(within(list).getByRole('button', { name: /Distální konec/ }));
    expect(currentLocation()).toBe('/chapters/c1?podkapitola=s3#text-kapitoly');
  });

  it('Předchozí / Další podkapitola at the bottom, no "Další kapitola" (R39), and back to the list', async () => {
    open('/chapters/c1?podkapitola=s2');
    await screen.findByText('Tělo je prohnuté.');
    const nav = screen.getByRole('navigation', { name: t('reader.nav.label') });
    expect(
      within(nav)
        .getByRole('link', { name: /Předchozí podkapitola.*Hlavice a krček/ })
        .getAttribute('href'),
    ).toBe('/chapters/c1?podkapitola=s1#text-kapitoly');
    expect(
      within(nav)
        .getByRole('link', { name: /Další podkapitola.*Distální konec/ })
        .getAttribute('href'),
    ).toBe('/chapters/c1?podkapitola=s3#text-kapitoly');
    expect(within(nav).getAllByRole('link')).toHaveLength(2);
    expect(screen.getByRole('link', { name: t('reader.backToList') }).getAttribute('href')).toBe('/chapters');
  });
});

describe('search in the chapter (#48)', () => {
  it('"chocholik" finds "chocholík" and "CHOCHOLIK" in two subchapters; Další moves to the second', async () => {
    open();
    await screen.findByText('model femur');
    await userEvent.click(screen.getByRole('button', { name: t('reader.toc.open') }));
    await userEvent.type(await screen.findByRole('searchbox', { name: t('reader.search.label') }), 'chocholik');
    const status = () =>
      screen.getByText((_, el) => el?.getAttribute('role') === 'status' && !!el.textContent?.includes('„'));
    expect(status().textContent).toBe(t('reader.search.count', { query: 'chocholik', count: 2, steps: 2 }));
    await userEvent.click(screen.getByRole('button', { name: t('reader.search.next') }));
    expect(screen.getByText(t('reader.search.at', { index: 1, count: 2, step: 1 }))).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: t('reader.search.next') }));
    expect(screen.getByText(t('reader.search.at', { index: 2, count: 2, step: 3 }))).toBeTruthy();
    // The second occurrence is in subchapter 3: the reader moved there.
    expect(currentLocation()).toBe('/chapters/c1?podkapitola=s3');
    expect(shownText().textContent).toContain('CHOCHOLIK');
  });

  it('an occurrence inside an area link stays painted after the subchapter (and the link) re-renders', async () => {
    open();
    await screen.findByText('model femur');
    await screen.findByRole('button', { name: /velký chocholík/ });
    await userEvent.click(screen.getByRole('button', { name: t('reader.toc.open') }));
    await userEvent.type(await screen.findByRole('searchbox', { name: t('reader.search.label') }), 'chocholik');
    const next = screen.getByRole('button', { name: t('reader.search.next') });
    await userEvent.click(next); // 1st occurrence: inside the area link in subchapter 1
    await userEvent.click(next); // 2nd: subchapter 3, the area link of subchapter 1 becomes plain text
    expect(await screen.findByText('model tibia')).toBeTruthy();
    await userEvent.click(next); // back to the 1st
    expect(await screen.findByText('model femur')).toBeTruthy();
    await vi.waitFor(() =>
      expect(painted.get('mish-chapter-search-current')?.map((r) => r.toString())).toEqual(['chocholík']),
    );
    expect(painted.get('mish-chapter-search')!.map((r) => r.toString())).toEqual(['chocholík', 'CHOCHOLIK']);
  });

  it('nothing found says so; the list keeps subchapters whose title matches', async () => {
    open();
    await screen.findByText('model femur');
    await userEvent.click(screen.getByRole('button', { name: t('reader.toc.open') }));
    const field = await screen.findByRole('searchbox', { name: t('reader.search.label') });
    await userEvent.type(field, 'telo');
    const list = screen.getByRole('list', { name: t('reader.toc.list') });
    // The heading and the paragraph of subchapter 2 (headings are text too).
    expect(
      within(list)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['2Tělo kosti2 výskyty']);
    await userEvent.clear(field);
    await userEvent.type(field, 'acetabulum');
    expect(screen.getByText(t('reader.search.none', { query: 'acetabulum' }))).toBeTruthy();
    expect(screen.getByText(t('reader.toc.noMatch'))).toBeTruthy();
  });
});

describe('area links and unavailable models', () => {
  it('an area link of the model on screen is a button; Enter highlights the area in the viewer', async () => {
    open();
    await screen.findByText('model femur');
    const link = await screen.findByRole('button', { name: /velký chocholík/ });
    link.focus();
    await userEvent.keyboard('{Enter}');
    expect(highlighted).toHaveBeenCalledWith('femur', 'mask', '#ff0000');
  });

  it('a model the student may not see (draft): "Model teď není dostupný" and the text still reads', async () => {
    models = [{ id: 'femur', name: 'Stehenní kost', model: { id: 'f1' } }];
    render(remote(i18n, '/chapters/c1?podkapitola=s3'));
    // `open` resets models; here only femur is returned, tibia (subchapter 3) is a draft.
    expect(await screen.findByText(t('reader.model.unavailable.title'))).toBeTruthy();
    // The viewer is not mounted for a model the reader may not see.
    expect(screen.queryByTestId('scene')).toBeNull();
    expect(shownText().textContent).toContain('Malý CHOCHOLIK');
  });
});

describe('the models cannot be loaded', () => {
  it('an outage of the models batch is an error with Zkusit znovu, not "Model teď není dostupný"; the text reads', async () => {
    batchStatus = 503;
    open();
    expect(await screen.findByText(t('reader.model.error'), {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByText(t('reader.model.unavailable.title'))).toBeNull();
    expect(shownText().textContent).toContain('Hlavice a krček');
    // Zkusit znovu asks again; once the batch answers, the model is shown.
    batchStatus = 200;
    await userEvent.click(screen.getByRole('button', { name: t('common.retry') }));
    expect(await screen.findByText('model femur')).toBeTruthy();
  });
});

describe('a chapter that cannot be read', () => {
  it.each([404, 400])('%s: "Kapitolu se nepodařilo načíst" without technical details, a way back', async (status) => {
    chapterStatus = status;
    open();
    expect(await screen.findByRole('heading', { level: 1, name: t('reader.error.title') })).toBeTruthy();
    expect(screen.getByText(t('reader.error.missing'))).toBeTruthy();
    expect(screen.queryByText(/NOT_FOUND|404/)).toBeNull();
    expect(screen.getByRole('link', { name: t('reader.backToList') })).toBeTruthy();
    // A missing chapter is not asked again (no back-off before the page, DEVCR-M2-8 MINOR 5).
    const asked = fetchSpy.mock.calls.filter(
      ([u]) => new URL(String(u), 'https://app').pathname === '/api/chapters/c1',
    );
    expect(asked).toHaveLength(1);
  });

  it('an outage shows the catalogue text and Zkusit znovu', { timeout: 15_000 }, async () => {
    chapterStatus = 503;
    await act(async () => open());
    // An outage is asked twice more (1 s + 2 s back-off) before the page gives up.
    expect(
      await screen.findByRole('heading', { level: 1, name: t('reader.error.title') }, { timeout: 8000 }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: t('common.retry') })).toBeTruthy();
  });
});

describe('images by id (R58, V11-5)', () => {
  it('an image stored by id is fetched with the token and shown as a blob: URL; one that cannot load is skipped', async () => {
    const blocks = chapter.content.blocks;
    const image = (id: string, imageId: string, alt: string) => ({
      id,
      type: 'image',
      data: { file: { imageId }, width: 40, height: 30, alt, caption: '' },
    });
    chapter.content = {
      blocks: [
        blocks[0]!,
        image('i1', IMAGE_OK, 'Hlavice zepředu'),
        image('i2', IMAGE_GONE, 'Chybí'),
        ...blocks.slice(1),
      ],
    } as never;
    const created: string[] = [];
    const { createObjectURL, revokeObjectURL } = URL;
    URL.createObjectURL = (blob: Blob | MediaSource) => {
      // A real Blob, as the browser requires (a string here was the bug the stack run found).
      if (!(blob instanceof Blob)) throw new TypeError('not a Blob');
      created.push('blob:x');
      return 'blob:https://app/img-1';
    };
    URL.revokeObjectURL = () => undefined;
    try {
      open();
      const img = await screen.findByRole('img', { name: 'Hlavice zepředu' });
      expect(img.getAttribute('src')).toBe('blob:https://app/img-1');
      expect(img.getAttribute('width')).toBe('40');
      expect(screen.queryByRole('img', { name: 'Chybí' })).toBeNull();
      const asked = fetchSpy.mock.calls.map(([input]) => new URL(String(input), 'https://app').pathname);
      expect(asked).toContain(`/api/chapters/images/${IMAGE_OK}`);
      expect(created).toHaveLength(1);
    } finally {
      chapter.content = { blocks } as never;
      Object.assign(URL, { createObjectURL, revokeObjectURL });
    }
  });
});
