// @vitest-environment jsdom
import { getListChaptersQueryKey } from '@mish/api-client/chapters';
import { getAuthClient } from '@mish/auth';
import { act, cleanup, configure, fireEvent, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { focusManager, onlineManager } from '@tanstack/react-query';
import { useImperativeHandle } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import { editorQueryKey } from '@mish/api-client';
import {
  getGetChapterQueryKey,
  getGetChapterQueryOptions,
  getListChapterAccessGrantsQueryKey,
} from '@mish/api-client/chapters';
import { SEVERITY, type ChapterContent } from '@mish/content';
import { SAME_PAGE_STATE } from '@mish/ui/page';
import type { I18n } from '@mish/i18n';
import type { DraftRecord, DraftStore } from '@mish/ui/local-draft';
import { closeToast, showToast } from '@mish/ui/toast';
import { fakeAuth, tokensFor } from '../auth';
import {
  browserRemote,
  currentLocation,
  followFragment,
  goTo,
  loadI18n,
  remote,
  shellQueryClient,
  testQueryClient,
  browserStep,
  events,
} from '../render';
import type { ContentEditorProps } from '../../src/editor/adapter';

// The chapter editor page over a fake API and a fake rich-text editor (the adapter of adapter.ts): the test plays the
// teacher's typing by handing the page documents, the way any library's adapter reports changes. The library itself
// is tested with its adapter.
const editor: {
  props?: ContentEditorProps;
  current: ChapterContent;
  inserted: unknown[];
  /** Pictures that could not be stored so far, and a wait of `save()` for one on its way. */
  lost: number;
  uploading?: Promise<void> | undefined;
  previewThrows?: boolean;
  pending?: (() => void) | undefined;
  focused: string[];
  focusedLinks: unknown[];
  shownBlocks: string[];
  outlineShown: number;
  /** The real editor says which part it shows a few renders after it was asked: here this many ms. */
  showLater?: number;
} = {
  current: { blocks: [] },
  inserted: [],
  lost: 0,
  focused: [],
  focusedLinks: [],
  shownBlocks: [],
  outlineShown: 0,
};
// #234: the toast entry is a light stand-in that loads the queue on the first toast; the notice is judged by the call.
vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  closeToast: vi.fn(),
  showToast: vi.fn(),
}));

vi.mock('../../src/editor/StudentPreview', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/editor/StudentPreview')>();
  return {
    StudentPreview: (props: Parameters<typeof real.StudentPreview>[0]) => {
      if (editor.previewThrows) throw new Error('the preview does not draw');
      return <real.StudentPreview {...props} />;
    },
  };
});

/** The copy this page wrote for an item: under a key of its own (#1080). */
const written = (key: string) => [...drafts.store!.data].find(([at]) => at.startsWith(`${key}~@`))?.[1];
/** The items copies are kept for, without the part that says which page wrote them. */
const items = () => [...drafts.store!.data.keys()].map((at) => at.replace(/~@[^~]*$/, ''));

vi.mock('../../src/editor/content', () => ({
  ContentEditor: function FakeEditor(props: ContentEditorProps) {
    editor.props = props;
    useImperativeHandle(props.ref, () => ({
      // As the adapter: a change still waiting is reported before the document is given.
      save: async () => {
        await editor.uploading;
        editor.pending?.();
        editor.pending = undefined;
        return editor.current;
      },
      flush: () => {
        editor.pending?.();
        editor.pending = undefined;
      },
      focusBlock: (id: string, link?: unknown) => {
        editor.focused.push(id);
        editor.focusedLinks.push(link ?? null);
      },
      lostPictures: () => editor.lost,
      showBlock: (id: string) => {
        editor.shownBlocks.push(id);
        if (editor.showLater) window.setTimeout(() => props.onPartChange(id), editor.showLater);
        else props.onPartChange(id);
      },
      showOutline: () => editor.outlineShown++,
      insertAreaLink: (area: unknown) => editor.inserted.push(area),
    }));
    return (
      <>
        <div role="textbox" aria-label={props.label} />
        {props.head}
        <div data-testid="beside">{props.aside}</div>
      </>
    );
  },
}));
// The scene is not under test here (the reader's tests cover it).
vi.mock('../../src/reader/SceneView', () => ({
  default: ({ activeModelId }: { activeModelId: string }) => <p data-model={activeModelId}>scene</p>,
}));

// The browser's IndexedDB does not exist in jsdom: the hook gets a memory store, the same interface (R57).
const drafts = vi.hoisted(() => ({
  store: null as null | (DraftStore & { data: Map<string, DraftRecord> }),
  renew: () => {},
}));
vi.mock('@mish/ui/local-draft', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mish/ui/local-draft')>();
  drafts.renew = () => void (drafts.store = actual.createMemoryStore());
  drafts.renew();
  return { ...actual, useLocalDraft: (o: object) => actual.useLocalDraft({ ...o, store: drafts.store! } as never) };
});

const type = (content: ChapterContent) =>
  act(() => {
    editor.current = content;
    editor.props!.onChange(content);
  });

const h1 = (id: string, text: string) => ({ id, type: 'header' as const, data: { text, level: 1 as const } });
const p = (id: string, text: string) => ({ id, type: 'paragraph' as const, data: { text } });
const area = (color: string) =>
  `<mark class="texture-link" data-model-id="femur" data-texture-id="mask" data-area-id="${color}">chocholík</mark>`;
const threeSubchapters = (link = area('a-choch')): ChapterContent => ({
  blocks: [
    h1('s1', 'Hlavice'),
    p('p1', `Leží tu ${link}.`),
    h1('s2', 'Tělo kosti'),
    p('p2', 'Tělo je prohnuté.'),
    h1('s3', 'Distální konec'),
    p('p3', 'Dva hrboly.'),
  ],
});

const femur = {
  id: 'femur',
  name: 'Stehenní kost',
  model: { id: 'f1' },
  otherTextures: [
    {
      id: 'mask',
      name: 'Povrch',
      textureFileId: 't1',
      csvContent: '#ff0000;Velký chocholík\n',
      areas: [{ areaId: 'a-choch', color: '#ff0000', name: 'Velký chocholík' }],
    },
  ],
};
const tibia = { id: 'tibia', name: 'Holenní kost', model: { id: 'f2' }, otherTextures: [] };

interface Call {
  method: string;
  url: URL;
  body: unknown;
  headers: Headers;
}
let calls: Call[];
let stored: Record<string, unknown> | null;
let updateStatus: number;
// #394: the answers of createChapter and deleteChapter (200/204 unless a test refuses them).
let createStatus: number;
// #524: this many creates are committed but their answers are lost.
let lostCreates: number;
let deleteStatus: number;
let publishStatus: number;
let unpublishStatus: number;
// 0 above: the answer is lost; whether the server had done it.
let unpublishDone: boolean;
let unpublishGate: Promise<void> | null;
// #582: the status a read of c1 answers with instead of the chapter.
let readStatus: number;
// #574: a save (PUT) or publish of c1 answers only when the test opens this gate.
let writeGate: Promise<void> | null;
let grants: unknown[];
// #990: the list of the chapter's grants answers only when the gate opens, or fails with this status.
let grantsGate: Promise<void> | null;
let grantsStatus: number;
let publishCode: string;
let publishErrors: unknown[] | undefined;
// PV-13: the version history, the restore's answer and the quizzes linked to the chapter.
let restoreStatus: number;
// #523: the restore answers only when the test opens this gate (a slow request).
let restoreGate: Promise<void> | null;
let linkedQuizzes: { id: string; name: string }[];
let quizTotal: number | undefined;
// #426: the model names' lookup answers only when the test opens this gate (a slow request).
let batchGate: Promise<void> | null;
// #426: the status the lookup answers with (500: the lookup failed).
let batchStatus: number;
// #867: the lookups of internal link targets answer only when the test opens this gate.
let summaryGate: Promise<void> | null;
/** Any address the renderer allows. */
const PICTURE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const savedVersion2 = {
  version: 2,
  name: 'Stehenní kost (dřív)',
  savedAt: '2026-12-10T09:30:00Z',
  savedBy: { id: 'alice-sub', name: 'Alice Nováková' },
  content: { blocks: [p('old1', 'Starý úvod kapitoly.')] },
};
const json = (body: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const problem = (status: number, code: string, errors?: unknown[]) =>
  json({ type: 'about:blank', title: code, status, code, ...(errors ? { errors } : {}) }, status);
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
  calls.push({ method, url, body, headers: new Headers(init?.headers) });
  if (url.pathname === '/api/models/batch') {
    if (batchGate) await batchGate;
    if (batchStatus !== 200) return problem(batchStatus, 'INTERNAL_ERROR');
    return json([femur, tibia].filter((m) => url.searchParams.getAll('ids').includes(m.id)));
  }
  if (url.pathname.endsWith('/summary') && summaryGate) await summaryGate;
  if (url.pathname === '/api/models/m-1/summary') return json({ id: 'm-1', name: 'Model' });
  if (url.pathname === '/api/models')
    return json({ elements: [femur, tibia], page: 0, size: 50, totalElements: 2, totalPages: 1 });
  if (url.pathname === '/api/chapters' && method === 'POST' && createStatus !== 201)
    return problem(createStatus, 'NOT_PERMITTED');
  if (url.pathname === '/api/chapters' && method === 'POST' && lostCreates > 0) {
    lostCreates--;
    throw new TypeError('Failed to fetch');
  }
  if (url.pathname === '/api/chapters' && method === 'POST')
    return json({ ...(body as object), id: 'new1', version: 1, state: 'draft', ownerId: 'alice-sub' }, 201);
  if (writeGate && url.pathname.startsWith('/api/chapters/c1') && (method === 'PUT' || method === 'POST'))
    await writeGate;
  if (url.pathname === '/api/chapters/c1/unpublish') {
    if (unpublishGate) await unpublishGate;
    if (unpublishStatus === 0) {
      if (unpublishDone) stored = { ...stored, version: 4, state: 'draft' };
      throw new TypeError('Failed to fetch');
    }
    if (unpublishStatus !== 200)
      return problem(unpublishStatus, unpublishStatus === 409 ? 'VERSION_CONFLICT' : 'NOT_PERMITTED');
    stored = { ...stored, version: 4, state: 'draft' };
    return json(stored);
  }
  if (url.pathname === '/api/chapters/c1/publish' && publishStatus === 0) throw new TypeError('Failed to fetch');
  if (url.pathname === '/api/chapters/c1/publish')
    return publishStatus === 200
      ? json({ chapter: stored, warnings: [] })
      : problem(publishStatus, publishCode, publishErrors);
  if (url.pathname === '/api/chapters/new1/publish')
    return publishStatus === 200
      ? json({ chapter: {}, warnings: [] })
      : problem(publishStatus, publishCode, publishErrors);
  if (url.pathname === '/api/chapters/new1' && method === 'GET')
    return json({
      id: 'new1',
      name: 'Nová',
      description: null,
      version: 1,
      state: 'draft',
      ownerId: 'alice-sub',
      mainModelId: 'femur',
      modelIds: ['femur'],
      subchapterModels: [],
      content: { blocks: [p('p1', 'Text.')] },
    });
  if (url.pathname === '/api/chapters/new1' && method === 'PUT')
    return json({
      ...(body as object),
      id: 'new1',
      version: (body as { version: number }).version + 1,
      state: 'draft',
      ownerId: 'alice-sub',
    });
  if (url.pathname === '/api/chapters/new1/access-grants') return json([]);
  if (url.pathname === '/api/chapters/c1' && method === 'PUT' && updateStatus === 429)
    return new Response(null, { status: 429 });
  if (url.pathname === '/api/chapters/c1' && method === 'PUT')
    return updateStatus === 200
      ? json({ ...stored, ...(body as object), version: (body as { version: number }).version + 1 })
      : problem(
          updateStatus,
          updateStatus === 413
            ? 'FILE_TOO_LARGE'
            : updateStatus === 403
              ? 'NOT_PERMITTED'
              : updateStatus === 500
                ? 'INTERNAL_ERROR'
                : 'VERSION_CONFLICT',
        );
  if (url.pathname === '/api/chapters/c1' && method === 'DELETE')
    return deleteStatus === 204 ? json(null, 204) : problem(deleteStatus, 'NOT_PERMITTED');
  if (url.pathname === '/api/chapters/c1/access-grants') {
    if (grantsGate) await grantsGate;
    return grantsStatus === 200 ? json(grants) : problem(grantsStatus, 'NOT_PERMITTED');
  }
  if (url.pathname === '/api/groups')
    return json({ elements: [{ id: 'g1', name: '1. ročník' }], total: 1, page: 0, size: 20 });
  if (url.pathname === '/api/users/students') return json([{ id: 'erik-sub', name: 'Erik Student', login: 'erik' }]);
  if (url.pathname === '/api/chapters/c1/versions')
    return json({
      total: 1,
      page: 0,
      elements: [{ ...savedVersion2, content: undefined }],
      current: { ...savedVersion2, content: undefined, version: stored?.version ?? 3, name: stored?.name ?? '' },
    });
  if (url.pathname === '/api/chapters/c1/versions/2') return json(savedVersion2);
  if (url.pathname === '/api/chapters/c1/versions/2/restore' && method === 'POST') {
    if (restoreGate) await restoreGate;
    if (restoreStatus !== 200) return problem(restoreStatus, 'VERSION_CONFLICT');
    stored = { ...stored, version: 4, name: savedVersion2.name, content: savedVersion2.content };
    return json(stored);
  }
  if (url.pathname === '/api/quizzes')
    return json({ elements: linkedQuizzes, total: quizTotal ?? linkedQuizzes.length, page: 0 });
  if (url.pathname === '/api/chapters/c1' && readStatus) return problem(readStatus, 'INTERNAL_ERROR');
  if (url.pathname === '/api/chapters/c1' && stored) return json(stored);
  return problem(404, 'NOT_FOUND');
});

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`chapters:${key}`, options);
const user = () => userEvent.setup();
/** The one warning about the three subchapters of `threeSubchapters` without a model of their own. */
const withoutModel = () =>
  t('editor.publishDialog.withoutModel', { titles: '„Hlavice“, „Tělo kosti“, „Distální konec“' });
const sent = (method: string, path: string) => calls.filter((c) => c.method === method && c.url.pathname === path);
/** Presses "Historie verzí" and returns the comparison of the page that opens over the editor (CH-081). */
async function openHistory(u = user()) {
  await u.click(screen.getByRole('button', { name: t('editor.actions.history') }));
  return screen.findByRole('region', { name: t('editor.history.compareTitle') });
}
/** "Obnovit celou verzi 2": the confirmation, once the version is read. */
async function askRestore(page: HTMLElement, u = user()) {
  await u.click(await within(page).findByRole('button', { name: t('editor.history.restore', { version: 2 }) }));
  await waitFor(() =>
    expect(within(page).getByRole<HTMLButtonElement>('button', { name: t('editor.history.confirm') }).disabled).toBe(
      false,
    ),
  );
}

beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
  i18n = await loadI18n();
  await import('../../src/editor/ChapterEditorPage');
  // The dialogs are lazy chunks; loaded here once, so the tests' waits measure the page, not the module import.
  await Promise.all([
    import('@mish/ui/dialog'),
    import('@mish/ui/select-dialog'),
    import('../../src/access/PublishAccess'),
  ]);
  vi.stubGlobal('fetch', fetchSpy);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 0));
});
beforeEach(() => {
  calls = [];
  stored = null;
  updateStatus = 200;
  createStatus = 201;
  lostCreates = 0;
  deleteStatus = 204;
  publishStatus = 200;
  unpublishStatus = 200;
  unpublishDone = false;
  unpublishGate = null;
  readStatus = 0;
  writeGate = null;
  editor.lost = 0;
  editor.uploading = undefined;
  grants = [];
  grantsGate = null;
  grantsStatus = 200;
  publishCode = 'MODEL_NOT_PUBLISHED';
  publishErrors = undefined;
  restoreStatus = 200;
  restoreGate = null;
  linkedQuizzes = [];
  quizTotal = undefined;
  batchGate = null;
  batchStatus = 200;
  summaryGate = null;
  editor.current = { blocks: [] };
  editor.pending = undefined;
  editor.inserted = [];
  editor.focused = [];
  editor.focusedLinks = [];
  editor.props = undefined;
  // A store of its own: an editor of an earlier test whose save ends late keeps writing to that test's store.
  drafts.renew();
});
afterEach(() => cleanup());

// The first render of the page and the first open dialog (React Aria, jsdom) cost several hundred ms of cold code on
// a fast machine and seconds on a 2-core CI runner; do that once here (own hook timeout 60 s), not inside the first test.
beforeAll(async () => {
  // Waits here may take seconds on a cold CI runner; the warm-up asserts nothing about speed.
  const previous = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: 30_000 });
  try {
    await import('../../src/editor/StudentPreview'); // a lazy chunk of the page (#234): resolved from the module cache in the tests
    calls = [];
    stored = null;
    editor.props = undefined;
    render(remote(i18n, '/chapters/new'));
    await screen.findByRole('heading', { level: 1, name: t('editor.title.create') });
    await waitFor(() => expect(editor.props).toBeDefined());
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: t('editor.models.chooseOf', { row: t('editor.models.main') }) }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('button', { name: 'Stehenní kost' });
    cleanup();
  } finally {
    configure({ asyncUtilTimeout: previous });
  }
}, 60_000);

/** The check no longer waits for the areas of the models. */
const areasRead = () => waitFor(() => expect(screen.queryByText(t('editor.check.checkingAreas'))).toBeNull());

/** The findings are listed only when asked (CH-059). */
const openList = async () => user().click(await screen.findByRole('button', { name: t('editor.check.list') }));

async function openNew() {
  render(remote(i18n, '/chapters/new'));
  await screen.findByRole('heading', { level: 1, name: t('editor.title.create') });
  await waitFor(() => expect(editor.props).toBeDefined());
}

async function openStored(
  chapter: Record<string, unknown> = {},
  queryClient = testQueryClient(),
  open: () => unknown = () => render(remote(i18n, '/chapters/c1/edit', queryClient)),
) {
  stored = {
    id: 'c1',
    name: 'Stehenní kost',
    description: null,
    version: 3,
    state: 'draft',
    ownerId: 'alice-sub',
    mainModelId: 'femur',
    modelIds: ['femur', 'tibia'],
    subchapterModels: [{ headingBlockId: 's2', modelId: 'tibia' }],
    content: threeSubchapters(),
    ...chapter,
  };
  editor.current = stored['content'] as ChapterContent;
  await open();
  await screen.findByRole('heading', { level: 1, name: t('editor.title.edit') });
  await waitFor(() => expect(editor.props).toBeDefined());
}

/** React Aria's menu needs frames that come later, not the immediate ones of this file. */
const realFrames = {
  request: window.requestAnimationFrame.bind(window),
  cancel: window.cancelAnimationFrame.bind(window),
};
async function withRealFrames<T>(run: () => Promise<T>): Promise<T> {
  const stubbed = [window.requestAnimationFrame, window.cancelAnimationFrame] as const;
  vi.stubGlobal('requestAnimationFrame', realFrames.request);
  vi.stubGlobal('cancelAnimationFrame', realFrames.cancel);
  try {
    return await run();
  } finally {
    vi.stubGlobal('requestAnimationFrame', stubbed[0]);
    vi.stubGlobal('cancelAnimationFrame', stubbed[1]);
  }
}

/** The control of a row's model, whatever it shows: a button to choose, or the menu of the actions. */
const rowControl = (row: string) =>
  screen.getByRole('button', {
    name: (name) =>
      name === t('editor.models.chooseOf', { row }) || name.endsWith(t('editor.models.optionsOf', { shown: '', row })),
  });

/** What a menu item does runs once the menu has closed. */
const menuActionRun = () => act(() => new Promise<void>((done) => setTimeout(done, 100)));

/** Runs one action of a row's model from its menu. */
async function modelAction(row: string, action: string) {
  await withRealFrames(async () => {
    const u = user();
    await u.click(rowControl(row));
    await u.click(await screen.findByRole('menuitem', { name: action }));
    await menuActionRun();
  });
}

/** The actions a row's menu offers; the menu is closed again. */
async function rowActions(row: string) {
  return await withRealFrames(async () => {
    const u = user();
    await u.click(rowControl(row));
    const names = (await screen.findAllByRole('menuitem')).map((item) => item.textContent);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    return names;
  });
}

async function pickModel(row: string, modelName: string) {
  await withRealFrames(async () => {
    const u = user();
    const control = rowControl(row);
    // A button that opens the picker, or one that opens a menu with the choice in it.
    const menu = control.getAttribute('aria-haspopup') !== 'dialog';
    await u.click(control);
    if (menu) {
      await u.click(
        await screen.findByRole('menuitem', {
          name: (name) =>
            [t('editor.models.change'), t('editor.models.chooseOwn'), t('editor.models.choose')].includes(name),
        }),
      );
      await menuActionRun();
    }
    const dialog = await screen.findByRole('dialog');
    await u.click(await within(dialog).findByRole('button', { name: modelName }));
    await u.click(within(dialog).getByRole('button', { name: t('editor.picker.confirm') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
}

const panelRow = (id: string) => document.querySelector<HTMLElement>(`[data-row="${id}"]`)!;

describe('the model preview beside the models (#994)', () => {
  const row = () => t('editor.models.row', { number: 2, title: 'Tělo kosti' });
  const previewed = () => screen.queryByText('scene')?.getAttribute('data-model') ?? null;

  it('shows the model the row has after another one is chosen, and closes when the row has none', async () => {
    await openStored({ mainModelId: null });
    await areasRead();
    await modelAction(row(), t('editor.models.preview'));
    await waitFor(() => expect(previewed()).toBe('tibia'));
    await pickModel(row(), 'Stehenní kost');
    await waitFor(() => expect(previewed()).toBe('femur'));
    await modelAction(row(), t('editor.models.remove'));
    expect(previewed()).toBeNull();
    expect(screen.queryByText(t('reader.model.loading'))).toBeNull();
  });
});

describe('creating a chapter (#25, #50)', () => {
  it('name, main model, a model for subchapter 2, an area link; saved as a draft with one Idempotency-Key', async () => {
    await openNew();
    const u = user();
    await u.type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), 'Stehenní kost');
    await type(threeSubchapters());
    await pickModel(t('editor.models.main'), 'Stehenní kost');
    // A chapter not published is offered published models and the teacher's own drafts (CH-075), no one else's.
    const listed = sent('GET', '/api/models').map((c) => c.url.searchParams);
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((q) => q.get('state') === 'published' || q.get('ownerId') === 'alice-sub')).toBe(true);
    await pickModel(t('editor.models.row', { number: 2, title: 'Tělo kosti' }), 'Holenní kost');
    expect(within(panelRow('s2')).getByText('Holenní kost')).toBeTruthy();

    await u.click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await waitFor(() => expect(sent('POST', '/api/chapters')).toHaveLength(1));
    const post = sent('POST', '/api/chapters')[0]!;
    expect(post.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(post.body).toMatchObject({
      name: 'Stehenní kost',
      description: null,
      mainModelId: 'femur',
      subchapterModels: [{ headingBlockId: 's2', modelId: 'tibia' }],
    });
    expect((post.body as { content: ChapterContent }).content.blocks).toHaveLength(6);
    expect(sent('POST', '/api/chapters/new1/publish')).toHaveLength(0);
    await waitFor(() => expect(currentLocation()).toBe('/chapters/new1/edit'));
  });

  it('one Idempotency-Key until the create is answered: a changed chapter is stored as its edit (#524, #646)', async () => {
    const fill = async () => {
      await openNew();
      await user().type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), 'Femur');
      await type(threeSubchapters());
      await pickModel(t('editor.models.main'), 'Stehenní kost');
    };
    const save = async (count: number) => {
      await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
      await waitFor(() => expect(sent('POST', '/api/chapters')).toHaveLength(count));
    };
    const keys = () => sent('POST', '/api/chapters').map((c) => c.headers.get('Idempotency-Key'));
    lostCreates = 2;
    await fill();
    await save(1);
    await screen.findByRole('alert');
    await save(2);
    expect(keys()[1]).toBe(keys()[0]);
    expect(await screen.findByText(t('editor.createUnknown.text'))).toBeTruthy();
    // The title does not claim more than the text.
    expect(screen.getByText(t('editor.left.saveUnknown'))).toBeTruthy();
    expect(screen.queryByText(t('editor.saveFailed'))).toBeNull();
    await user().type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), ' 2');
    await save(3);
    expect(keys()[2]).toBe(keys()[0]);
    expect(sent('POST', '/api/chapters')[2]!.body).toEqual(sent('POST', '/api/chapters')[0]!.body);
    await waitFor(() => expect(currentLocation()).toBe('/chapters/new1/edit'));
    expect(sent('PUT', '/api/chapters/new1').map((c) => c.body)).toEqual([
      expect.objectContaining({ name: 'Femur 2', version: 1 }),
    ]);
    cleanup();
    drafts.store!.data.clear();
    await fill();
    await save(4);
    expect(sent('POST', '/api/chapters')[3]!.body).toEqual(sent('POST', '/api/chapters')[0]!.body);
    expect(keys()[3]).not.toBe(keys()[0]);
  }, 30_000);

  it('a create without an answer, then a reload: the restored draft repeats it and stores its text as an edit (#646)', async () => {
    lostCreates = 1;
    const name = () => screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }) as HTMLInputElement;
    const save = () => user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await openNew();
    await user().type(name(), 'Femur');
    await type(threeSubchapters());
    await pickModel(t('editor.models.main'), 'Stehenní kost');
    await save();
    await screen.findByRole('alert');
    await user().type(name(), ' dál');
    cleanup();
    await openNew();
    await user().click(await screen.findByRole('button', { name: t('editor.localDraft.restore') }));
    await waitFor(() => expect(name().value).toBe('Femur dál'));
    await save();
    await waitFor(() => expect(currentLocation()).toBe('/chapters/new1/edit'));
    const posts = sent('POST', '/api/chapters');
    expect(posts).toHaveLength(2);
    expect(posts[1]!.headers.get('Idempotency-Key')).toBe(posts[0]!.headers.get('Idempotency-Key'));
    expect(sent('PUT', '/api/chapters/new1').map((c) => c.body)).toEqual([
      expect.objectContaining({ name: 'Femur dál', version: 1 }),
    ]);
  }, 30_000);

  it('a repeat answered REQUEST_ALREADY_DONE after a reload: the made chapter gets the text, the draft ends (#737)', async () => {
    lostCreates = 1;
    const usual = fetchSpy.getMockImplementation()!;
    onTestFinished(() => void fetchSpy.mockImplementation(usual));
    let posted = 0;
    fetchSpy.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'https://app').pathname;
      const repeat = path === '/api/chapters' && init?.method === 'POST' && ++posted > 1;
      const response = await usual(input, init);
      if (!repeat) return response;
      return json({ type: 'x', title: 'x', status: 409, code: 'REQUEST_ALREADY_DONE', params: { id: 'new1' } }, 409);
    });
    const name = () => screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }) as HTMLInputElement;
    const save = () => user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await openNew();
    await user().type(name(), 'Femur');
    await type(threeSubchapters());
    await pickModel(t('editor.models.main'), 'Stehenní kost');
    await save();
    await screen.findByRole('alert');
    await user().type(name(), ' dál');
    cleanup();
    await openNew();
    await user().click(await screen.findByRole('button', { name: t('editor.localDraft.restore') }));
    await waitFor(() => expect(name().value).toBe('Femur dál'));
    await save();
    await waitFor(() => expect(currentLocation()).toBe('/chapters/new1/edit'));
    expect(sent('POST', '/api/chapters')).toHaveLength(2);
    expect(sent('PUT', '/api/chapters/new1').map((c) => c.body)).toEqual([
      expect.objectContaining({ name: 'Femur dál', version: 1 }),
    ]);
    await waitFor(() => expect(items()).toEqual([]));
  }, 30_000);

  it('a create without an answer, changed by someone else since: a conflict over version 1, the text stays (#646)', async () => {
    lostCreates = 1;
    const usual = fetchSpy.getMockImplementation()!;
    onTestFinished(() => void fetchSpy.mockImplementation(usual));
    fetchSpy.mockImplementation(async (input, init) => {
      const response = await usual(input, init);
      if (new URL(String(input), 'https://app').pathname !== '/api/chapters/new1') return response;
      // Dana's version 2: a write over version 1 is refused. Late enough for the editor to be the chapter's by then.
      if (init?.method === 'PUT') {
        await new Promise((resolve) => setTimeout(resolve, 200));
        const params = { savedByName: 'Dana' };
        return json({ type: 'about:blank', title: 'x', status: 409, code: 'VERSION_CONFLICT', params }, 409);
      }
      return json({ ...((await response.json()) as object), name: 'Od Dany', version: 2 });
    });
    const name = () => screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }) as HTMLInputElement;
    const save = () => user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await openNew();
    await user().type(name(), 'Femur');
    await type(threeSubchapters());
    await pickModel(t('editor.models.main'), 'Stehenní kost');
    await save();
    await screen.findByRole('alert');
    await user().type(name(), ' dál');
    await save();
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
    expect(within(dialog).getByText(t('editor.conflict.text', { who: 'named', name: 'Dana' }))).toBeTruthy();
    // The text is kept, and the dialog says so.
    expect(within(dialog).getByText(t('editor.conflict.reloadNote'))).toBeTruthy();
    expect(written('alice-sub:chapter:new1')).toMatchObject({ kept: true });
    expect(sent('PUT', '/api/chapters/new1').map((c) => c.body)).toEqual([expect.objectContaining({ version: 1 })]);
    expect(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')), hidden: true })).toHaveProperty(
      'value',
      'Femur dál',
    );
    // Under the chapter's own key: under "new" it would be offered there and create the chapter again.
    await waitFor(() => expect(items()).toEqual(['alice-sub:chapter:new1']));
  }, 30_000);

  it('left while the repeat runs: the text is kept for the found chapter, not for "new" (#646)', async () => {
    lostCreates = 1;
    const usual = fetchSpy.getMockImplementation()!;
    onTestFinished(() => void fetchSpy.mockImplementation(usual));
    let release!: () => void;
    const answered = new Promise<void>((resolve) => (release = resolve));
    let posts = 0;
    fetchSpy.mockImplementation(async (input, init) => {
      const response = await usual(input, init);
      const path = new URL(String(input), 'https://app').pathname;
      if (path === '/api/chapters/new1' && init?.method === 'PUT') return problem(409, 'VERSION_CONFLICT');
      if (path === '/api/chapters' && init?.method === 'POST') posts++;
      // The first create is lost, the repeat is held.
      if (path === '/api/chapters' && posts === 1) await answered;
      return response;
    });
    const name = () => screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) });
    const save = () => user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await openNew();
    await user().type(name(), 'Femur');
    await type(threeSubchapters());
    await pickModel(t('editor.models.main'), 'Stehenní kost');
    await save();
    await screen.findByRole('alert');
    await user().type(name(), ' dál');
    await save();
    await waitFor(() => expect(sent('POST', '/api/chapters')).toHaveLength(2));
    cleanup();
    release();
    await waitFor(() => expect(sent('PUT', '/api/chapters/new1')).toHaveLength(1));
    // Under "new" it would be offered there, and saving it would create the chapter again.
    await waitFor(() => expect(items()).toEqual(['alice-sub:chapter:new1']));
  }, 30_000);

  it.each([
    ['a create already done, not named', 409, 'REQUEST_ALREADY_DONE', false],
    ['a repeated create refused for being signed out', 401, 'UNAUTHENTICATED', true],
  ] as const)(
    'left, %s: not known (#1050)',
    async (_, status, code, repeated) => {
      lostCreates = repeated ? 1 : 0;
      const usual = fetchSpy.getMockImplementation()!;
      onTestFinished(() => void fetchSpy.mockImplementation(usual));
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let posts = 0;
      fetchSpy.mockImplementation(async (input, init) => {
        const path = new URL(String(input), 'https://app').pathname;
        if (path !== '/api/chapters' || init?.method !== 'POST' || ++posts < (repeated ? 2 : 1))
          return usual(input, init);
        await held;
        return problem(status, code);
      });
      const save = () => user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
      await openNew();
      await user().type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), 'Femur');
      await type(threeSubchapters());
      await pickModel(t('editor.models.main'), 'Stehenní kost');
      await save();
      if (repeated) {
        await screen.findByRole('alert');
        await save();
      }
      await waitFor(() => expect(posts).toBe(repeated ? 2 : 1));
      await act(async () => void (await goTo('/chapters')));
      vi.mocked(showToast).mockClear();
      await act(async () => {
        release();
        await giveUpSigningIn();
      });
      expect(vi.mocked(showToast).mock.calls.map(([toast]) => toast.title)).toEqual([t('editor.left.saveUnknown')]);
    },
    30_000,
  );

  it('the text saved over the found chapter leaves no draft of it behind (#1050)', async () => {
    lostCreates = 1;
    const usual = fetchSpy.getMockImplementation()!;
    onTestFinished(() => void fetchSpy.mockImplementation(usual));
    fetchSpy.mockImplementation(async (input, init) => {
      const response = await usual(input, init);
      if (init?.method === 'PUT') await new Promise((resolve) => setTimeout(resolve, 200));
      return response;
    });
    const name = () => screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) });
    const save = () => user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await openNew();
    await user().type(name(), 'Femur');
    await type(threeSubchapters());
    await pickModel(t('editor.models.main'), 'Stehenní kost');
    await save();
    await screen.findByRole('alert');
    await user().type(name(), ' dál');
    await save();
    await waitFor(() => expect(sent('PUT', '/api/chapters/new1')).toHaveLength(1));
    await waitFor(() => expect(currentLocation()).toBe('/chapters/new1/edit'));
    await waitFor(() => expect(items()).toEqual([]));
  }, 30_000);

  it.each([
    ['the save works', false, 200, 'VALIDATION_FAILED', 2],
    ['the publish works', true, 200, 'VALIDATION_FAILED', 3],
    ['the publish is refused', true, 422, 'VALIDATION_FAILED', 2],
    ['the publish meets a change', true, 409, 'VERSION_CONFLICT', 2],
  ] as const)(
    'typed over the found chapter, left, then %s: the typed text is kept (#1050)',
    async (_, publish, status, code, version) => {
      lostCreates = 1;
      publishStatus = status;
      publishCode = code;
      const usual = fetchSpy.getMockImplementation()!;
      onTestFinished(() => void fetchSpy.mockImplementation(usual));
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      fetchSpy.mockImplementation(async (input, init) => {
        const response = await usual(input, init);
        if (init?.method === 'PUT') await held;
        return response;
      });
      const name = () => screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) });
      const press = async () => {
        await user().click(
          screen.getByRole('button', { name: t(publish ? 'editor.actions.publish' : 'editor.actions.saveDraft') }),
        );
        if (!publish) return;
        const dialog = await screen.findByRole('dialog', { name: t('editor.publishDialog.title') });
        await within(dialog).findByText(i18n.t('access:publish.quizzes'));
        await user().click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirm') }));
      };
      await openNew();
      await user().type(name(), 'Femur');
      await type(threeSubchapters());
      await pickModel(t('editor.models.main'), 'Stehenní kost');
      await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
      await screen.findByRole('alert');
      await user().type(name(), ' dál');
      await press();
      await waitFor(() => expect(sent('PUT', '/api/chapters/new1')).toHaveLength(1));
      await waitFor(() => expect(currentLocation()).toBe('/chapters/new1/edit'));
      await user().type(name(), ' a víc');
      await act(async () => void (await goTo('/chapters')));
      await act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 100));
      });
      expect(written('alice-sub:chapter:new1')).toMatchObject({
        baseVersion: version,
        body: { name: 'Femur dál a víc' },
        kept: true,
      });
    },
    30_000,
  );

  it('empty name, empty content and a link to a missing area block saving: nothing is sent (mishappfrontend#79)', async () => {
    await openNew();
    const u = user();
    await pickModel(t('editor.models.main'), 'Stehenní kost');
    await u.click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    const alert = await screen.findByText(t('editor.blocked.title'));
    // #875: said in the save bar, beside the button that was pressed, also in a window where the bar does not stick.
    expect(alert.closest('[data-mish-save-bar]')).not.toBeNull();
    expect(screen.getAllByText(new RegExp(t('editor.findings.CHAPTER_TITLE_EMPTY'))).length).toBeGreaterThan(0);
    expect(
      screen.getAllByText(new RegExp(t('editor.findings.CHAPTER_CONTENT_EMPTY').slice(0, 15))).length,
    ).toBeGreaterThan(0);

    await u.type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), 'Kapitola');
    await type(threeSubchapters(area('a-gone')));
    await waitFor(() =>
      expect(screen.getAllByText(t('editor.findings.AREA_LINK_MISSING', { text: 'chocholík' })).length).toBeGreaterThan(
        0,
      ),
    );
    await u.click(screen.getByRole('button', { name: t('editor.actions.publish') }));
    expect(sent('POST', '/api/chapters')).toHaveLength(0);
    // Kontrola links to the block, through the adapter, and names the broken link to select there (#390).
    await openList();
    await u.click(screen.getAllByRole('button', { name: t('editor.check.goTo') })[0]!);
    expect(editor.focused).toEqual(['p1']);
    expect(editor.focusedLinks).toEqual([
      { text: 'chocholík', area: { modelId: 'femur', textureId: 'mask', areaId: 'a-gone' } },
    ]);
  });

  it('CH-035: Kontrola finds a link to a chapter that does not exist, and leaves a link to one that does', async () => {
    await openNew();
    await type({
      blocks: [
        h1('s1', 'Hlavice'),
        p('p1', 'Viz <a href="/chapters/does-not-exist">kapitola</a> a <a href="/models/m-1">model</a>.'),
      ],
    });
    const missing = t('editor.findings.INTERNAL_LINK_MISSING', { text: 'kapitola', kind: 'chapter' });
    await openList();
    expect((await screen.findAllByText(missing)).length).toBeGreaterThan(0);
    expect(screen.queryByText(t('editor.findings.INTERNAL_LINK_MISSING', { text: 'model', kind: 'model' }))).toBeNull();
    // It is a warning: publishing asks first, saving is not blocked by it.
    expect(sent('GET', '/api/chapters/does-not-exist/summary').length).toBe(1);
  });

  it('CH-070: a link to a draft and one the readers may not all open are warnings, also in the publish dialog', async () => {
    const usual = fetchSpy.getMockImplementation()!;
    onTestFinished(() => void fetchSpy.mockImplementation(usual));
    const asked: string[] = [];
    fetchSpy.mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'https://app');
      const summary = /^\/api\/chapters\/(draft|closed|other)\/summary$/.exec(url.pathname)?.[1];
      if (summary) return json({ id: summary, state: summary === 'draft' ? 'draft' : 'published' });
      if (url.pathname === '/api/chapters/link-reach') {
        asked.push(url.search);
        // Open to the group it has now, not to everybody.
        const closed = url.searchParams.get('everybody') === 'true' ? ['closed', 'other'] : [];
        return json({ restrictedChapterIds: closed });
      }
      return usual(input, init);
    });
    await openNew();
    const u = user();
    await u.type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), 'Kapitola');
    await type({
      blocks: [
        h1('s1', 'Hlavice'),
        p('p1', '<a href="/chapters/draft">rozepsaná</a>, <a href="/chapters/closed">uzavřená</a>'),
        p('p2', '<a href="/chapters/other">jiná</a>'),
      ],
    });
    await openList();
    const draft = t('editor.findings.INTERNAL_LINK_DRAFT', { text: 'rozepsaná', kind: 'chapter' });
    expect((await screen.findAllByText(draft)).length).toBeGreaterThan(0);
    // No readers yet: nothing to compare the published ones with.
    expect(asked).toEqual([]);
    await pickModel(t('editor.models.main'), 'Stehenní kost');
    // React Aria's lists need frames that come later.
    await withRealFrames(async () => {
      await u.click(screen.getByRole('button', { name: t('editor.actions.publish') }));
      const dialog = await screen.findByRole('dialog', { name: t('editor.publishDialog.title') });
      expect(within(dialog).getByText(draft)).toBeTruthy();
      await u.click(await within(dialog).findByRole('button', { name: new RegExp(i18n.t('access:publish.audience')) }));
      await u.click(await screen.findByRole('option', { name: i18n.t('access:publish.audiences.all') }));
      const closed = t('editor.publishDialog.restrictedLinks', { links: '„uzavřená“, „jiná“' });
      expect(await within(dialog).findByText(closed)).toBeTruthy();
      // Nothing is blocked.
      expect(
        within(dialog).getByRole<HTMLButtonElement>('button', { name: t('editor.publishDialog.confirm') }).disabled,
      ).toBe(false);
      await u.click(within(dialog).getByRole('button', { name: t('editor.publishDialog.back') }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });
  });

  it('CH-070: while the links are being compared, and past the cap, Kontrola and the dialog say so', async () => {
    const usual = fetchSpy.getMockImplementation()!;
    onTestFinished(() => void fetchSpy.mockImplementation(usual));
    fetchSpy.mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'https://app');
      if (url.pathname === '/api/chapters/link-reach') return new Promise<Response>(() => undefined);
      return usual(input, init);
    });
    grants = [{ id: 'a', target: { type: 'group', groupId: 'g1' }, active: true, origin: { type: 'direct' } }];
    const links = Array.from({ length: 26 }, (_, i) => `<a href="/chapters/t${i}">cíl ${i}</a>`).join(' ');
    await openStored({ content: { blocks: [h1('s1', 'Hlavice'), p('p1', links)] }, subchapterModels: [] });
    expect(await screen.findByText(t('editor.check.checkingLinks'))).toBeTruthy();
    expect(screen.getByText(t('editor.check.linksUnjudged'))).toBeTruthy();
    await user().click(screen.getByRole('button', { name: t('editor.actions.publish') }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(t('editor.check.checkingLinks'))).toBeTruthy();
    expect(within(dialog).getByText(t('editor.check.linksUnjudged'))).toBeTruthy();
    await user().click(within(dialog).getByRole('button', { name: t('editor.publishDialog.back') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('without a main model the chapter cannot be saved (CH-004)', async () => {
    await openNew();
    const u = user();
    await u.type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), 'Kapitola');
    await type({ blocks: [p('p1', 'Text.')] });
    await u.click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    expect(await screen.findByText(t('editor.blocked.title'))).toBeTruthy();
    expect(sent('POST', '/api/chapters')).toHaveLength(0);
  });

  it('publishing with warnings asks first; "Přesto publikovat" saves and publishes', async () => {
    await openNew();
    const u = user();
    await u.type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), 'Kapitola');
    await type(threeSubchapters());
    await pickModel(t('editor.models.main'), 'Stehenní kost');
    await u.click(screen.getByRole('button', { name: t('editor.actions.publish') }));
    const dialog = await screen.findByRole('dialog', { name: t('editor.publishDialog.title') });
    expect(within(dialog).getByText(withoutModel())).toBeTruthy();
    expect(sent('POST', '/api/chapters')).toHaveLength(0);
    await u.click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirm') }));
    await waitFor(() => expect(sent('POST', '/api/chapters/new1/publish')).toHaveLength(1));
    // #248: the default choice of who reads adds nobody (CRS-013).
    expect(sent('POST', '/api/chapters/new1/publish')[0]!.body).toEqual({
      version: 1,
      access: { audience: 'existing' },
    });
    await waitFor(() => expect(currentLocation()).toBe('/chapters/new1'));
  });

  it('the first publication with warnings is described with them and their count, not with the form of access', async () => {
    await openNew();
    const u = user();
    await u.type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), 'Kapitola');
    await type(threeSubchapters());
    await pickModel(t('editor.models.main'), 'Stehenní kost');
    await u.click(screen.getByRole('button', { name: t('editor.actions.publish') }));
    const dialog = await screen.findByRole('dialog', { name: t('editor.publishDialog.title') });
    await within(dialog).findByText(i18n.t('access:publish.title'));
    // No model for each of the three subchapters: three warnings, one sentence.
    const count = 3;
    const read = () =>
      (dialog.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent)
        .join(' ');
    await waitFor(() => expect(read()).toContain(t('editor.publishDialog.warnings', { count })));
    expect(read()).toContain(withoutModel());
    expect(read()).not.toContain(i18n.t('access:publish.title'));
    expect(read()).not.toContain(i18n.t('access:publish.quizzes'));
  });
});

describe('editing a chapter', () => {
  it.each([
    ['a draft', 'draft', ['alice-sub']],
    ['a published chapter', 'published', []],
  ])('CH-075: the picker of %s asks for the own drafts only when not published', async (_, state, owners) => {
    await openStored({ state });
    await pickModel(t('editor.models.main'), 'Holenní kost');
    const drafts = sent('GET', '/api/models').filter((c) => c.url.searchParams.get('state') === 'draft');
    expect(drafts.map((c) => c.url.searchParams.get('ownerId'))).toEqual(owners);
  });

  it('says the default-model warning once, with all its subchapters, before publishing', async () => {
    await openStored({ state: 'published', subchapterModels: [] });
    await user().click(screen.getByRole('button', { name: t('editor.actions.savePublished') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.publishDialog.title') });
    const said = within(dialog).getByText(withoutModel());
    expect(said.closest('ul')!.children).toHaveLength(1);
    // As many as the check panel counts.
    expect(within(dialog).getByText(t('editor.publishDialog.warnings', { count: 3 }))).toBeTruthy();
  });

  it('renaming a heading keeps its model; deleting it warns before saving drops the model (#50)', async () => {
    await openStored();
    await waitFor(() => expect(within(panelRow('s2')).getByText('Holenní kost')).toBeTruthy());
    const renamed = threeSubchapters();
    renamed.blocks[2] = h1('s2', 'Diafýza');
    await type(renamed);
    await waitFor(() => expect(within(panelRow('s2')).getByText(/Diafýza/)).toBeTruthy());
    expect(within(panelRow('s2')).getByText('Holenní kost')).toBeTruthy();

    await type({ blocks: renamed.blocks.filter((b) => b.id !== 's2' && b.id !== 'p2') });
    const warning = t('editor.findings.SUBCHAPTER_MODEL_ORPHANED', { title: 'Diafýza', model: 'Holenní kost' });
    await openList();
    await waitFor(() => expect(screen.getAllByText(warning).length).toBeGreaterThanOrEqual(2));
    await user().click(screen.getByRole('button', { name: t('editor.actions.publish') }));
    const dialog = await screen.findByRole('dialog', { name: t('editor.publishDialog.title') });
    await user().click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirm') }));
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
    expect(sent('PUT', '/api/chapters/c1')[0]!.body).toMatchObject({ version: 3, subchapterModels: [] });
    expect(sent('POST', '/api/chapters/c1/publish')[0]!.body).toEqual({
      version: 4,
      access: { audience: 'existing' },
    });
  });

  it('#681: the question before publishing changes is described with its warnings and how many there are', async () => {
    await openStored({ state: 'published' });
    await waitFor(() => expect(within(panelRow('s2')).getByText('Holenní kost')).toBeTruthy());
    await type({ blocks: threeSubchapters().blocks.filter((b) => b.id !== 's2' && b.id !== 'p2') });
    const warning = t('editor.findings.SUBCHAPTER_MODEL_ORPHANED', { title: 'Tělo kosti', model: 'Holenní kost' });
    await openList();
    await waitFor(() => expect(screen.getAllByText(warning).length).toBeGreaterThanOrEqual(2));
    await user().click(screen.getByRole('button', { name: t('editor.actions.savePublished') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.publishDialog.title') });
    // The deleted subchapter's model, and two subchapters without one.
    const count = 3;
    const read = () =>
      (dialog.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent)
        .join(' ');
    await waitFor(() => expect(read()).toContain(warning));
    expect(read()).toContain(t('editor.publishDialog.warnings', { count }));
    expect(read()).toContain(t('editor.publishDialog.published'));
  });

  it('#426: while the model names load, the rows say so, not "Model není dostupný"; then the names', async () => {
    let open!: () => void;
    batchGate = new Promise<void>((resolve) => (open = resolve));
    await openStored();
    await waitFor(() => expect(sent('GET', '/api/models/batch')).toHaveLength(1));
    for (const row of ['main', 's2']) {
      expect(within(panelRow(row)).getByText(t('editor.models.loading'))).toBeTruthy();
      expect(within(panelRow(row)).queryByText(t('editor.models.unknown'))).toBeNull();
    }
    expect(screen.queryByText(new RegExp(t('editor.models.unknown')))).toBeNull();
    await act(async () => open());
    await waitFor(() => expect(within(panelRow('s2')).getByText('Holenní kost')).toBeTruthy());
    expect(within(panelRow('main')).getByText('Stehenní kost')).toBeTruthy();
    expect(screen.queryByText(t('editor.models.loading'))).toBeNull();
  });

  it('#426: a failed lookup leaves "loading": the rows say "Model není dostupný" next to the panel\'s error', async () => {
    batchStatus = 500;
    await openStored();
    await waitFor(() => expect(screen.getByText(t('editor.models.error'))).toBeTruthy());
    for (const row of ['main', 's2']) expect(within(panelRow(row)).getByText(t('editor.models.unknown'))).toBeTruthy();
    expect(screen.queryByText(t('editor.models.loading'))).toBeNull();
  });

  it('#426: a chapter with 20 models, the main model changed: no lookup asks for more than 20 ids (CH-029)', async () => {
    const ghosts = Array.from({ length: 19 }, (_, i) => `g${i + 1}`);
    await openStored({
      mainModelId: 'femur',
      modelIds: ['femur', ...ghosts],
      subchapterModels: ghosts.map((g, i) => ({ headingBlockId: `h${i + 1}`, modelId: g })),
    });
    await waitFor(() => expect(sent('GET', '/api/models/batch')).toHaveLength(1));
    await pickModel(t('editor.models.main'), 'Holenní kost');
    await waitFor(() => expect(sent('GET', '/api/models/batch')).toHaveLength(2));
    const sizes = sent('GET', '/api/models/batch').map((c) => c.url.searchParams.getAll('ids').length);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(20);
    await waitFor(() => expect(within(panelRow('main')).getByText('Holenní kost')).toBeTruthy());
    expect(screen.queryByText(t('editor.models.error'))).toBeNull();
  });

  it('#426: a saved model the teacher removed is out of the area catalog: its area link is flagged', async () => {
    // "Hlavice" (s1) has Stehenní kost and the link to its area; the main model is Holenní kost.
    await openStored({
      mainModelId: 'tibia',
      modelIds: ['tibia', 'femur'],
      subchapterModels: [{ headingBlockId: 's1', modelId: 'femur' }],
    });
    const missing = t('editor.findings.AREA_LINK_MISSING', { text: 'chocholík' });
    await waitFor(() => expect(within(panelRow('s1')).getByText('Stehenní kost')).toBeTruthy());
    expect(screen.queryByText(missing)).toBeNull();
    await modelAction(t('editor.models.row', { number: 1, title: 'Hlavice' }), t('editor.models.remove'));
    await openList();
    await waitFor(() => expect(screen.getAllByText(missing).length).toBeGreaterThan(0));
  });

  it('#426: a lookup that finished without the model says "Model není dostupný" for that model only', async () => {
    await openStored({
      modelIds: ['femur', 'ghost'],
      subchapterModels: [{ headingBlockId: 's2', modelId: 'ghost' }],
    });
    await waitFor(() => expect(within(panelRow('main')).getByText('Stehenní kost')).toBeTruthy());
    expect(within(panelRow('s2')).getByText(t('editor.models.unknown'))).toBeTruthy();
    expect(screen.queryByText(t('editor.models.loading'))).toBeNull();
  });

  it('#234: "Náhled pro studenty" loads the preview on first use and shows the unsaved text the way a student gets it', async () => {
    await openStored({ mainModelId: null, modelIds: [], subchapterModels: [] });
    await user().click(screen.getByRole('button', { name: t('editor.actions.preview') }));
    const strip = await screen.findByRole('region', { name: t('editor.actions.preview') });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Stehenní kost');
    expect(screen.getByRole('button', { name: t('reader.toc.open') })).toBeTruthy();
    await user().click(within(strip).getByRole('button', { name: t('editor.actions.backToEdit') }));
    await waitFor(() => expect(screen.queryByRole('region', { name: t('editor.actions.preview') })).toBeNull());
  });

  it('#994: the preview takes the window; closing it leads back to the same place and saves nothing', async () => {
    await openStored({ mainModelId: null, modelIds: [], subchapterModels: [] });
    const page = document.querySelector('[data-remote="chapters"]')!.closest<HTMLElement>('body > *')!;
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const scrollY = vi.spyOn(window, 'scrollY', 'get').mockReturnValue(420);
    onTestFinished(() => (scrollTo.mockRestore(), scrollY.mockRestore()));
    const toggle = screen.getByRole('button', { name: t('editor.actions.preview') });
    await user().click(toggle);
    // The bar's own button is "Zpět k úpravám" at once; the preview's is there when its code is.
    await waitFor(() => expect(document.querySelector('[data-preview="students"]')).not.toBeNull());
    const back = screen.getByRole('button', { name: t('editor.actions.backToEdit') });
    await waitFor(() => expect(document.activeElement).toBe(back));
    // Nothing of the page is drawn, read or reached behind it.
    expect(page.style.display).toBe('none');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('main').closest('[data-preview="students"]')).not.toBeNull();
    scrollTo.mockClear();
    await user().keyboard('{Escape}');
    await waitFor(() => expect(document.querySelector('[data-preview="students"]')).toBeNull());
    expect(page.style.display).toBe('');
    expect(scrollTo).toHaveBeenLastCalledWith(0, 420);
    expect(document.activeElement).toBe(toggle);
    // Neither a save nor a student's reading, and the form is as unchanged as before.
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
    expect(calls.filter((c) => c.url.pathname.includes('reading-progress'))).toEqual([]);
    expect(screen.queryByText(`· ${t('editor.status.dirty')}`)).toBeNull();
    expect(drafts.store!.data.size).toBe(0);
  });

  it('#994: Back closes the preview without a question, Forward opens it again, the next Back asks as before', async () => {
    window.history.replaceState({ idx: 0, key: 'list' }, '', '/chapters');
    await openStored({ mainModelId: null, modelIds: [], subchapterModels: [] }, testQueryClient(), () =>
      render(browserRemote(i18n, '/chapters/c1/edit')),
    );
    await user().type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), ' II');
    const entries = window.history.length;
    const toggle = screen.getByRole('button', { name: t('editor.actions.preview') });
    const preview = () => document.querySelector('[data-preview="students"]');
    await user().click(toggle);
    await waitFor(() => expect(preview()).not.toBeNull());
    expect(window.history.length).toBe(entries + 1);
    await browserStep(-1);
    await waitFor(() => expect(preview()).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(window.location.pathname).toBe('/chapters/c1/edit');
    expect(document.activeElement).toBe(toggle);
    // Forward opens it from where the author is by then, and closing leads back there.
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const scrollY = vi.spyOn(window, 'scrollY', 'get').mockReturnValue(777);
    onTestFinished(() => (scrollTo.mockRestore(), scrollY.mockRestore()));
    await browserStep(1);
    await waitFor(() => expect(preview()).not.toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    scrollY.mockReturnValue(0);
    scrollTo.mockClear();
    await browserStep(-1);
    await waitFor(() => expect(scrollTo).toHaveBeenLastCalledWith(0, 777));
    await browserStep(1);
    await waitFor(() => expect(preview()).not.toBeNull());
    // Two presses of the button are one step back: the editor stays.
    const back = screen.getByRole('button', { name: t('editor.actions.backToEdit') });
    // jsdom takes two steps asked for at once to the same entry, a browser may not: they are counted.
    const go = vi.spyOn(window.history, 'go');
    onTestFinished(() => go.mockRestore());
    await act(async () => {
      fireEvent.click(back);
      fireEvent.click(back);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await waitFor(() => expect(preview()).toBeNull());
    expect(go).toHaveBeenCalledExactlyOnceWith(-1);
    expect(window.history.state).toMatchObject({ key: 'in-app', idx: 1 });
    await browserStep(-1);
    expect(await screen.findByRole('alertdialog', { name: t('editor.leave.title') })).toBeTruthy();
  });

  it('#994: an error of the preview stays in it: the editor and its text are there, the bar leads back', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs what a boundary caught.
    editor.previewThrows = true;
    onTestFinished(() => void (editor.previewThrows = false));
    await openStored({ mainModelId: null, modelIds: [], subchapterModels: [] });
    const name = () => screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) });
    await user().type(name(), ' II');
    await user().click(screen.getByRole('button', { name: t('editor.actions.preview') }));
    expect(await screen.findByText(t('editor.preview.failed'))).toBeTruthy();
    await user().click(screen.getByRole('button', { name: t('editor.actions.backToEdit') }));
    await waitFor(() => expect(screen.queryByText(t('editor.preview.failed'))).toBeNull());
    expect((name() as HTMLInputElement).value).toBe('Stehenní kost II');
  });

  it('#994: two presses before the page is drawn anew make one entry, and closing always gets out', async () => {
    window.history.replaceState({ idx: 0, key: 'list' }, '', '/chapters');
    await openStored({ mainModelId: null, modelIds: [], subchapterModels: [] }, testQueryClient(), () =>
      render(browserRemote(i18n, '/chapters/c1/edit')),
    );
    const entries = window.history.length;
    const toggle = screen.getByRole('button', { name: t('editor.actions.preview') });
    const preview = () => document.querySelector('[data-preview="students"]');
    // Inside one `act` nothing is drawn in between, as with a double click.
    await act(async () => {
      fireEvent.click(toggle);
      await new Promise((resolve) => setTimeout(resolve));
      fireEvent.click(toggle);
      await new Promise((resolve) => setTimeout(resolve));
    });
    await waitFor(() => expect(preview()).not.toBeNull());
    expect(window.history.length).toBe(entries + 1);
    // An entry of the preview twice, however it came: closing goes back over both.
    await act(async () => {
      const state = window.history.state as { idx: number };
      window.history.pushState({ ...state, idx: state.idx + 1, key: 'twice' }, '');
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
    });
    await user().click(screen.getByRole('button', { name: t('editor.actions.backToEdit') }));
    await waitFor(() => expect(preview()).toBeNull());
    expect(window.history.state).toMatchObject({ key: 'in-app', idx: 1 });
  });

  it('#994: no preview while a save is on its way; what the save then says is on the page', async () => {
    let reject!: (error: Error) => void;
    writeGate = new Promise<void>((_, refuse) => (reject = refuse));
    await openStored({ mainModelId: 'femur', subchapterModels: [] });
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    const toggle = screen.getByRole('button', { name: t('editor.actions.preview') }) as HTMLButtonElement;
    await waitFor(() => expect(toggle.disabled).toBe(true));
    await user().click(toggle);
    // The narrow bar's menu says it as well.
    await user().click(screen.getByRole('button', { name: i18n.t('common:saveBar.more') }));
    const item = await screen.findByRole('menuitem', { name: t('editor.actions.preview') });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    await user().keyboard('{Escape}');
    expect(document.querySelector('[data-preview="students"]')).toBeNull();
    await act(async () => {
      reject(new TypeError('offline'));
    });
    expect(await screen.findByText(t('editor.saveFailed'))).toBeTruthy();
    expect(toggle.disabled).toBe(false);
  });

  it('#994: a save that starts while the preview is being got ready closes it', async () => {
    writeGate = new Promise<void>(() => undefined);
    await openStored({ mainModelId: 'femur', subchapterModels: [] });
    let uploaded!: () => void;
    editor.uploading = new Promise<void>((resolve) => (uploaded = resolve));
    await user().click(screen.getByRole('button', { name: t('editor.actions.preview') }));
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await act(async () => {
      uploaded();
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(calls.some((c) => c.method === 'PUT')).toBe(true);
    await waitFor(() => expect(document.querySelector('[data-preview="students"]')).toBeNull());
  });

  it('#994: the preview is not opened for an editor left while it was being got ready', async () => {
    await openStored({ mainModelId: null, modelIds: [], subchapterModels: [] });
    let uploaded!: () => void;
    editor.uploading = new Promise<void>((resolve) => (uploaded = resolve));
    await user().click(screen.getByRole('button', { name: t('editor.actions.preview') }));
    await act(async () => {
      await goTo('/chapters');
    });
    await act(async () => {
      uploaded();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(currentLocation()).toBe('/chapters');
  });

  it('#994: an entry left by the preview of an earlier form (a reload) is stepped back from', async () => {
    await openStored();
    await act(async () => {
      await goTo('/chapters/c1/edit?again', { state: { studentPreview: 'gone' } });
    });
    await waitFor(() => expect(currentLocation()).toBe('/chapters/c1/edit'));
    expect(document.querySelector('[data-preview="students"]')).toBeNull();
    // Back from there leaves the editor at once: no entry of the preview is left behind the editor's.
    expect(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) })).toBeTruthy();
  });

  it('a stale version gets "Kapitola se mezitím změnila"; loading the current version reads it again (CH-023)', async () => {
    await openStored();
    updateStatus = 409;
    await type(threeSubchapters());
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
    const reads = sent('GET', '/api/chapters/c1').length;
    await user().click(within(dialog).getByRole('button', { name: t('editor.conflict.reload') }));
    await waitFor(() => expect(sent('GET', '/api/chapters/c1').length).toBe(reads + 1));
  });

  it('a save the gateway refuses as too large (413, whatever its body) says the chapter is too large, not a generic failure', async () => {
    await openStored();
    updateStatus = 413;
    await type(threeSubchapters());
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    expect(await screen.findByText(t('editor.findings.DOCUMENT_TOO_LARGE'))).toBeTruthy();
  });

  it('a published chapter saves with "Uložit změny" and is not published again', async () => {
    await openStored({
      state: 'published',
      subchapterModels: [
        { headingBlockId: 's1', modelId: 'femur' },
        { headingBlockId: 's2', modelId: 'tibia' },
        { headingBlockId: 's3', modelId: 'femur' },
      ],
    });
    expect(screen.queryByRole('button', { name: t('editor.actions.saveDraft') })).toBeNull();
    await user().click(screen.getByRole('button', { name: t('editor.actions.savePublished') }));
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
    expect(sent('POST', '/api/chapters/c1/publish')).toHaveLength(0);
  });

  it('deleting asks in a dialog and sends the version (R36); then the listing', async () => {
    await openStored();
    await user().click(screen.getByRole('button', { name: t('editor.actions.delete') }));
    const dialog = await screen.findByRole('alertdialog', { name: /^Smazat kapitolu „.+“\?$/ });
    await user().click(within(dialog).getByRole('button', { name: t('editor.deleteDialog.confirm') }));
    await waitFor(() => expect(sent('DELETE', '/api/chapters/c1')).toHaveLength(1));
    expect(sent('DELETE', '/api/chapters/c1')[0]!.url.searchParams.get('version')).toBe('3');
    await waitFor(() => expect(currentLocation()).toBe('/chapters'));
  });

  // #676: signing out asks the same way before it drops anything.
  it('a name typed by keyboard counts as unsaved for whoever asks', async () => {
    const unsaved = () => !window.dispatchEvent(new Event('mish:leave-guard-check', { cancelable: true }));
    await openStored();
    expect(unsaved()).toBe(false);
    screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }).focus();
    await user().keyboard(' II');
    expect(unsaved()).toBe(true);
  });

  it('a reload asks while the save is on its way, not once it is stored', async () => {
    const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    await openStored();
    await user().type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), ' II');
    let release!: () => void;
    writeGate = new Promise<void>((resolve) => (release = resolve));
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
    expect(reloadAsks()).toBe(true);
    await act(async () => release());
    await waitFor(() => expect(screen.queryByText(`· ${t('editor.status.dirty')}`)).toBeNull());
    expect(reloadAsks()).toBe(false);
  });

  it('#715: leaving during a save asks without offering another save; stored, the author gets there', async () => {
    await openStored();
    await user().type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), ' II');
    let release!: () => void;
    writeGate = new Promise<void>((resolve) => (release = resolve));
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
    await user().click(screen.getByRole('button', { name: t('editor.actions.cancel') }));
    const dialog = await screen.findByRole('alertdialog', { name: i18n.t('common:save.leave.title') });
    expect(within(dialog).queryByRole('button', { name: t('editor.leave.saveDraft') })).toBeNull();
    expect(currentLocation()).toBe('/chapters/c1/edit');
    // The text is in the browser although the five seconds have not passed.
    await waitFor(async () =>
      expect((written('alice-sub:chapter:c1')?.body as { name: string }).name).toContain(' II'),
    );
    await act(async () => release());
    await waitFor(() => expect(currentLocation()).toBe('/chapters/c1'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('a save that fails under the question about leaving: after "Zůstat" the keyboard is on the save button', async () => {
    await openStored();
    await user().type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), ' II');
    let reject!: (error: Error) => void;
    writeGate = new Promise<void>((_, refuse) => (reject = refuse));
    const saveDraft = () => screen.getByRole('button', { name: t('editor.actions.saveDraft') });
    await user().click(saveDraft());
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
    // As a browser, which takes the focus from a disabled button (jsdom leaves it); then a way out as Back.
    (document.activeElement as HTMLElement).blur();
    const link = Object.assign(document.createElement('a'), { href: '/models' });
    document.body.append(link);
    fireEvent.click(link);
    link.remove();
    await screen.findByRole('alertdialog', { name: i18n.t('common:save.leave.title') });
    await act(async () => reject(new TypeError('Failed to fetch')));
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.leave.title') });
    await user().click(within(dialog).getByRole('button', { name: t('editor.leave.stay') }));
    await waitFor(() => expect(document.activeElement).toBe(saveDraft()));
  });

  /** A save held on its way, and "Zrušit" asked about; `fail` / `conflict` end it. */
  async function leaveWhileSaving() {
    await openStored();
    await user().type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), ' II');
    let release!: () => void;
    let reject!: (error: Error) => void;
    writeGate = new Promise<void>((resolve, refuse) => ((release = resolve), (reject = refuse)));
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
    await user().click(screen.getByRole('button', { name: t('editor.actions.cancel') }));
    const dialog = await screen.findByRole('alertdialog', { name: i18n.t('common:save.leave.title') });
    return {
      dialog,
      fail: () => act(async () => reject(new TypeError('Failed to fetch'))),
      conflict: () => {
        updateStatus = 409;
        return act(async () => release());
      },
    };
  }

  it('#715: left during a save that then fails, the draft is kept', async () => {
    const { dialog, fail } = await leaveWhileSaving();
    await user().click(within(dialog).getByRole('button', { name: i18n.t('common:save.leave.leave') }));
    await waitFor(() => expect(currentLocation()).toBe('/chapters/c1'));
    await fail();
    const record = written('alice-sub:chapter:c1');
    expect((record?.body as { name: string } | undefined)?.name).toContain(' II');
  });

  it('#715: a conflict takes the place of the leave question, never over it', async () => {
    const { conflict } = await leaveWhileSaving();
    await conflict();
    expect(await screen.findByRole('alertdialog', { name: t('editor.conflict.title') })).toBeTruthy();
    // `hidden`: a dialog under another one is out of reach for a role query otherwise.
    expect(screen.getAllByRole('alertdialog', { hidden: true })).toHaveLength(1);
  });

  it('leaving with unsaved changes asks "Odejít ze stránky?"', async () => {
    await openStored();
    await user().type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), ' II');
    await user().click(screen.getByRole('button', { name: t('editor.actions.cancel') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.leave.title') });
    expect(currentLocation()).toBe('/chapters/c1/edit');
    await user().click(within(dialog).getByRole('button', { name: t('editor.leave.leave') }));
    await waitFor(() => expect(currentLocation()).toBe('/chapters/c1'));
  });

  it("someone else's chapter: the editor is not offered (D1)", async () => {
    stored = null;
    await act(async () => {
      stored = { id: 'c1', name: 'Cizí', version: 1, ownerId: 'dana-sub', content: { blocks: [] } };
      render(remote(i18n, '/chapters/c1/edit'));
    });
    // #993: the card of a whole-page state, its title the h1.
    const heading = await screen.findByRole('heading', { level: 1, name: t('editor.notOwner.title') });
    expect(heading.closest('[data-error-view="forbidden"]')).not.toBeNull();
    expect(screen.queryByRole('textbox', { name: t('editor.content.label') })).toBeNull();
  });

  it('the area dialog offers only existing areas and hands the choice to the editor', async () => {
    await openStored();
    act(() => editor.props!.onAreaLinkRequest(null));
    const dialog = await screen.findByRole('dialog', { name: t('editor.area.title') });
    const u = user();
    // The only model with areas and its only texture are chosen already: the area is what is left.
    const model = within(dialog).getByLabelText<HTMLSelectElement>(t('editor.area.model'));
    await waitFor(() => expect(model.value).toBe('femur'));
    expect(within(dialog).getByLabelText<HTMLSelectElement>(t('editor.area.texture')).value).toBe('mask');
    expect(document.activeElement).toBe(within(dialog).getByLabelText(t('editor.area.area')));
    await u.selectOptions(within(dialog).getByLabelText(t('editor.area.model')), 'femur');
    await u.selectOptions(within(dialog).getByLabelText(t('editor.area.texture')), 'mask');
    await u.selectOptions(within(dialog).getByLabelText(t('editor.area.area')), 'a-choch');
    await u.click(within(dialog).getByRole('button', { name: t('editor.area.confirm') }));
    expect(editor.inserted).toEqual([{ modelId: 'femur', textureId: 'mask', areaId: 'a-choch' }]);
  });
});

describe('leaving and the local draft (#67, R57, NAV-006, NAV-007)', () => {
  const seed = (body: Record<string, unknown>, record: Partial<DraftRecord> = {}) =>
    drafts.store!.put('alice-sub:chapter:c1', { baseVersion: 3, savedAt: Date.now() + 1000, body, ...record });
  const draftBody = (name: string) => ({
    name,
    description: '',
    mainModelId: 'femur',
    subModels: {},
    content: threeSubchapters(),
  });
  const nameField = () => screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) });

  it('NAV-006: a draft chapter offers Zůstat, Odejít bez uložení and Uložit koncept; the last saves, then goes on', async () => {
    await openStored();
    await user().type(nameField(), ' II');
    await user().click(screen.getByRole('button', { name: t('editor.actions.cancel') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.leave.title') });
    expect(within(dialog).getByRole('button', { name: t('editor.leave.stay') })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: t('editor.leave.leave') })).toBeTruthy();
    await user().click(within(dialog).getByRole('button', { name: t('editor.leave.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
    expect(sent('PUT', '/api/chapters/c1')[0]!.body).toMatchObject({ name: 'Stehenní kost II', version: 3 });
    await waitFor(() => expect(currentLocation()).toBe('/chapters/c1'));
  });

  it('NAV-006: a published chapter says "Uložit změny" instead', async () => {
    await openStored({ state: 'published' });
    await user().type(nameField(), ' II');
    await user().click(screen.getByRole('button', { name: t('editor.actions.cancel') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.leave.title') });
    expect(within(dialog).getByRole('button', { name: t('editor.leave.savePublished') })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: t('editor.leave.saveDraft') })).toBeNull();
  });

  it('NAV-006: Uložit koncept that is refused by the check keeps the user in the editor', async () => {
    await openStored();
    await user().clear(nameField());
    await user().click(screen.getByRole('button', { name: t('editor.actions.cancel') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.leave.title') });
    await user().click(within(dialog).getByRole('button', { name: t('editor.leave.saveDraft') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(sent('PUT', '/api/chapters/c1')).toHaveLength(0);
    expect(currentLocation()).toBe('/chapters/c1/edit');
  });

  it('NAV-007: a newer local version is offered and Obnovit puts it into the form', async () => {
    await seed(draftBody('Rozepsaná kapitola'));
    await openStored();
    await user().click(await screen.findByRole('button', { name: t('editor.localDraft.restore') }));
    await waitFor(() => expect((nameField() as HTMLInputElement).value).toBe('Rozepsaná kapitola'));
    expect(screen.queryByRole('button', { name: t('editor.localDraft.restore') })).toBeNull();
  });

  it('#756 NAV-006: a text the editor has not reported yet makes leaving ask', async () => {
    await openStored();
    const leaving = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leaving()).toBe(false);
    act(() => editor.props!.onPending!());
    expect(leaving()).toBe(true);
  });

  it('NAV-007: "Obnovit" refused by a full storage says that the space is used up and what to do', async () => {
    await seed(draftBody('Rozepsaná kapitola'));
    await openStored();
    const restore = await screen.findByRole('button', { name: t('editor.localDraft.restore') });
    await user().type(nameField(), ' II');
    drafts.store!.change = () => Promise.reject(new DOMException('no room', 'QuotaExceededError'));
    await user().click(restore);
    expect(await screen.findByText(t('editor.localDraft.full'))).toBeTruthy();
    expect(screen.queryByText(t('editor.localDraft.failed'))).toBeNull();
  });

  it('#756 NAV-007: a text the editor has not reported yet is stored by Obnovit and offered next', async () => {
    await seed(draftBody('Rozepsaná kapitola'));
    await openStored();
    const restore = await screen.findByRole('button', { name: t('editor.localDraft.restore') });
    const typed: ChapterContent = { blocks: [p('p1', 'Napsáno těsně před Obnovit.')] };
    // Within the editor's debounce: the page has not heard of the text.
    editor.current = typed;
    editor.pending = () => editor.props!.onChange(typed);
    await user().click(restore);
    await waitFor(() => expect((nameField() as HTMLInputElement).value).toBe('Rozepsaná kapitola'));
    await waitFor(() =>
      expect(
        [...drafts.store!.data.values()].map((r) => (r.body as { content: ChapterContent }).content),
      ).toContainEqual(typed),
    );
    await user().click(await screen.findByRole('button', { name: t('editor.localDraft.restore') }));
    await waitFor(() => expect(editor.props!.initial).toEqual(typed));
  });

  it('NAV-007: an older local version (server saved later, version moved on) is not offered', async () => {
    await seed(draftBody('Staré'), { baseVersion: 1, savedAt: Date.now() - 60_000 });
    await openStored({ updated: new Date().toISOString() });
    await waitFor(() => expect(drafts.store!.data.size).toBe(1)); // purge ran, the record is young
    await act(async () => {});
    expect(screen.queryByRole('button', { name: t('editor.localDraft.restore') })).toBeNull();
  });

  it('NAV-007: a draft based on an older server version warns that the chapter changed in the meantime', async () => {
    await seed(draftBody('Rozepsaná'), { baseVersion: 2 });
    await openStored();
    expect(await screen.findByText(t('editor.localDraft.outdated'))).toBeTruthy();
  });

  it('NAV-007: Zahodit deletes the record', async () => {
    await seed(draftBody('Rozepsaná'));
    await openStored();
    await user().click(await screen.findByRole('button', { name: t('editor.localDraft.discard') }));
    await waitFor(() => expect(drafts.store!.data.size).toBe(0));
  });

  it('#443: after Zahodit the keyboard goes on in the name field, not on <body>', async () => {
    await seed(draftBody('Rozepsaná'));
    await openStored();
    await user().click(await screen.findByRole('button', { name: t('editor.localDraft.discard') }));
    await waitFor(() => expect(screen.queryByRole('button', { name: t('editor.localDraft.discard') })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(nameField()));
  });

  it('#443: Zahodit under a preview that cannot be shown (name field hidden) goes on to "Zpět k úpravám"', async () => {
    await seed(draftBody('Rozepsaná'));
    await openStored();
    await screen.findByRole('button', { name: t('editor.localDraft.discard') });
    editor.current = { blocks: [{ id: 'x', type: 'unknown', data: {} }] } as unknown as ChapterContent;
    await user().click(screen.getByRole('button', { name: t('editor.actions.preview') }));
    expect(await screen.findByText(t('editor.preview.invalid'))).toBeTruthy();
    const back = screen.getByRole('button', { name: t('editor.actions.backToEdit') });
    await user().click(screen.getByRole('button', { name: t('editor.localDraft.discard') }));
    await waitFor(() => expect(screen.queryByRole('button', { name: t('editor.localDraft.discard') })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(back));
  });

  it('NAV-007: the record is deleted after the save', async () => {
    await seed(draftBody('Rozepsaná'));
    await openStored();
    await user().click(await screen.findByRole('button', { name: t('editor.localDraft.restore') }));
    await waitFor(() => expect((nameField() as HTMLInputElement).value).toBe('Rozepsaná'));
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
    await waitFor(() => expect(drafts.store!.data.size).toBe(0));
  });

  it('NAV-007: Odejít bez uložení deletes the local record (a deliberate discard)', async () => {
    await seed(draftBody('Rozepsaná'));
    await openStored();
    await screen.findByRole('button', { name: t('editor.localDraft.restore') });
    await user().type(nameField(), ' II');
    await user().click(screen.getByRole('button', { name: t('editor.actions.cancel') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.leave.title') });
    await user().click(within(dialog).getByRole('button', { name: t('editor.leave.leave') }));
    await waitFor(() => expect(currentLocation()).toBe('/chapters/c1'));
    // What was typed now goes with the answer; the offer was not answered, so its text stays.
    await waitFor(() =>
      expect([...drafts.store!.data.values()].map((r) => (r.body as { name: string }).name)).toEqual(['Rozepsaná']),
    );
  });
});

// #248, CRS-023: publishing a draft asks who reads it; all signed-in is the default, groups and students are optional.
describe('publishing a draft: who reads it (#248)', () => {
  // The pickers' dialogs schedule a frame and cancel it from inside its own callback: the file's synchronous stub
  // (cb runs before the id exists) would throw there, so these tests give frames a real (macrotask) turn.
  beforeEach(() => {
    vi.stubGlobal(
      'requestAnimationFrame',
      (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number,
    );
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  });
  afterEach(() => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 0));
  });
  const ta = (key: string, options: Record<string, unknown> = {}) => i18n.t(`access:${key}`, options);
  async function openDialog() {
    await openStored({ subchapterModels: [], modelIds: ['femur'], content: { blocks: [p('p1', 'Text.')] } });
    const fine = { blocks: [p('p1', 'Text upravený.')] };
    await type(fine);
    await user().click(screen.getByRole('button', { name: t('editor.actions.publish') }));
    return screen.findByRole('dialog', { name: t('editor.publishDialog.titlePlain') });
  }
  const chooseSelected = async (dialog: HTMLElement) => {
    const u = user();
    await u.click(await within(dialog).findByRole('button', { name: new RegExp(ta('publish.audience')) }));
    await u.click(await screen.findByRole('option', { name: ta('publish.audiences.selected') }));
  };

  it('CRS-023: a draft without warnings is published through the dialog; it explains that quizzes follow the chapter', async () => {
    const dialog = await openDialog();
    expect(await within(dialog).findByText(ta('publish.quizzes'))).toBeTruthy();
    expect(sent('PUT', '/api/chapters/c1')).toHaveLength(0);
    await user().click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirmPlain') }));
    await waitFor(() => expect(sent('POST', '/api/chapters/c1/publish')).toHaveLength(1));
    expect(sent('POST', '/api/chapters/c1/publish')[0]!.body).toEqual({
      version: 4,
      access: { audience: 'existing' },
    });
  });

  it('CRS-023: selected group and student → publishChapter with exactly these targets, nothing for all signed-in', async () => {
    const u = user();
    const dialog = await openDialog();
    await chooseSelected(dialog);
    await u.click(within(dialog).getByRole('button', { name: ta('publish.addGroup') }));
    const groupPicker = await screen.findByRole('dialog', { name: ta('groupPicker.title') });
    await u.click(await within(groupPicker).findByRole('button', { name: /1\. ročník/ }));
    await u.click(within(groupPicker).getByRole('button', { name: ta('picker.pick') }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: ta('groupPicker.title') })).toBeNull());
    await u.click(within(dialog).getByRole('button', { name: ta('publish.addStudent') }));
    const studentPicker = await screen.findByRole('dialog', { name: ta('picker.title') });
    await u.type(within(studentPicker).getByRole('searchbox'), 'eri');
    await u.click(await within(studentPicker).findByRole('button', { name: /Erik Student/ }));
    await u.click(within(studentPicker).getByRole('button', { name: ta('picker.pick') }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: ta('picker.title') })).toBeNull());
    const chosen = within(dialog).getByRole('list', { name: ta('publish.chosen') });
    expect(within(chosen).getByText(ta('target.group', { name: '1. ročník' }))).toBeTruthy();
    expect(within(chosen).getByText(ta('target.user', { name: 'Erik Student' }))).toBeTruthy();
    await u.click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirmPlain') }));
    await waitFor(() => expect(sent('POST', '/api/chapters/c1/publish')).toHaveLength(1));
    expect(sent('POST', '/api/chapters/c1/publish')[0]!.body).toEqual({
      version: 4,
      access: {
        audience: 'selected',
        targets: [
          { type: 'group', groupId: 'g1' },
          { type: 'user', userId: 'erik-sub' },
        ],
      },
    });
  });

  it('CRS-023: "selected" with nobody chosen says so and sends nothing (not even the save)', async () => {
    const u = user();
    const dialog = await openDialog();
    await chooseSelected(dialog);
    await u.click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirmPlain') }));
    expect(await within(dialog).findByRole('alert')).toHaveProperty('textContent', ta('publish.required'));
    expect(sent('PUT', '/api/chapters/c1')).toHaveLength(0);
    expect(sent('POST', '/api/chapters/c1/publish')).toHaveLength(0);
  });

  it('CRS-023: a draft that already has a direct "all signed-in" grant warns when "selected" is chosen (409 otherwise)', async () => {
    grants = [
      {
        id: 'a1',
        chapterId: 'c1',
        target: { type: 'all-authenticated' },
        validFrom: null,
        validTo: null,
        origin: { type: 'direct' },
        active: true,
      },
    ];
    const dialog = await openDialog();
    expect(await within(dialog).findByText(ta('publish.existing', { count: 1 }))).toBeTruthy();
    expect(within(dialog).queryByText(ta('publish.allExists.title'))).toBeNull();
    await chooseSelected(dialog);
    expect(await within(dialog).findByText(ta('publish.allExists.title'))).toBeTruthy();
  });

  const allGrant = {
    id: 'a1',
    chapterId: 'c1',
    target: { type: 'all-authenticated' },
    validFrom: null,
    validTo: null,
    origin: { type: 'direct' },
    active: true,
  };
  const pickGroup = async (dialog: HTMLElement) => {
    const u = user();
    await u.click(within(dialog).getByRole('button', { name: ta('publish.addGroup') }));
    const picker = await screen.findByRole('dialog', { name: ta('groupPicker.title') });
    await u.click(await within(picker).findByRole('button', { name: /1\. ročník/ }));
    await u.click(within(picker).getByRole('button', { name: ta('picker.pick') }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: ta('groupPicker.title') })).toBeNull());
  };

  const groupGrant = (over: Record<string, unknown> = {}) => ({
    id: 'a2',
    chapterId: 'c1',
    target: { type: 'group', groupId: 'g2' },
    groupName: '2. ročník',
    validFrom: null,
    validTo: null,
    origin: { type: 'direct' },
    active: true,
    ...over,
  });
  const confirmButton = (dialog: HTMLElement) =>
    within(dialog).getByRole('button', { name: t('editor.publishDialog.confirmPlain') });
  const publishedBody = async () => {
    await waitFor(() => expect(sent('POST', '/api/chapters/c1/publish')).toHaveLength(1));
    return sent('POST', '/api/chapters/c1/publish')[0]!.body;
  };
  const readers = (who: string) => ta('publish.readers', { who });

  it.each([
    ['a group', {}],
    ["a course's group", { origin: { type: 'course', courseId: 'k1' } }],
  ])('#990: a draft given to %s starts from it, says who will read it and publishing adds nothing', async (_, over) => {
    grants = [groupGrant(over)];
    const dialog = await openDialog();
    expect(
      await within(dialog).findByRole('button', { name: new RegExp(ta('publish.audiences.selected')) }),
    ).toBeTruthy();
    expect(within(dialog).getByText(readers(ta('target.group', { name: '2. ročník' })))).toBeTruthy();
    expect(within(dialog).queryByText(ta('publish.noneChosen'))).toBeNull();
    await user().click(confirmButton(dialog));
    expect(await publishedBody()).toEqual({ version: 4, access: { audience: 'existing' } });
  });

  it('#990: an access that is over counts and is said with its day', async () => {
    grants = [groupGrant({ validTo: '2020-03-01T12:00:00.000Z', active: false })];
    const dialog = await openDialog();
    const said = await within(dialog).findByText(/2\. ročník/);
    expect(said.textContent).toContain('2020');
    // Never "will see it" for an access that does not apply.
    expect(said.textContent).toContain(ta('publish.nobodyNow', { who: '' }).split(':')[0]);
    await user().click(confirmButton(dialog));
    expect(await publishedBody()).toEqual({ version: 4, access: { audience: 'existing' } });
  });

  it('#990: a group added on top is said with the existing one and is what is sent', async () => {
    grants = [groupGrant()];
    const dialog = await openDialog();
    await within(dialog).findByRole('button', { name: ta('publish.addGroup') });
    await pickGroup(dialog);
    const both = [ta('target.group', { name: '2. ročník' }), ta('target.group', { name: '1. ročník' })].join(', ');
    expect(within(dialog).getByText(readers(both))).toBeTruthy();
    await user().click(confirmButton(dialog));
    expect(await publishedBody()).toEqual({
      version: 4,
      access: { audience: 'selected', targets: [{ type: 'group', groupId: 'g1' }] },
    });
  });

  it('#990: a chapter without any access is published to nobody unless the author says otherwise', async () => {
    const dialog = await openDialog();
    expect(await within(dialog).findByText(ta('publish.nobody'))).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: new RegExp(ta('publish.audiences.none')) })).toBeTruthy();
    await user().click(confirmButton(dialog));
    expect(await publishedBody()).toEqual({ version: 4, access: { audience: 'existing' } });
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: t('editor.toast.publishedNobody'),
          action: expect.objectContaining({ label: t('editor.toast.setAccess') }),
        }),
      ),
    );
  });

  it('#990: publishing drops the dialog’s copy of the access, so the page does not show what was before', async () => {
    const queryClient = testQueryClient();
    const key = getListChapterAccessGrantsQueryKey('c1');
    await openStored(
      { subchapterModels: [], modelIds: ['femur'], content: { blocks: [p('p1', 'Text.')] } },
      queryClient,
    );
    await type({ blocks: [p('p1', 'Text upravený.')] });
    await user().click(screen.getByRole('button', { name: t('editor.actions.publish') }));
    const dialog = await screen.findByRole('dialog', { name: t('editor.publishDialog.titlePlain') });
    await within(dialog).findByText(ta('publish.nobody'));
    expect(queryClient.getQueryData(key)).toEqual([]);
    // Whatever asks next gets no answer yet: only the copy from before the publish could be shown.
    grantsGate = new Promise<void>(() => undefined);
    await user().click(confirmButton(dialog));
    await waitFor(() => expect(currentLocation()).toBe('/chapters/c1'));
    expect(queryClient.getQueryData(key)).toBeUndefined();
  });

  it('#990: "all signed-in" is a deliberate step and the dialog says that everybody will see it', async () => {
    const u = user();
    const dialog = await openDialog();
    await u.click(await within(dialog).findByRole('button', { name: new RegExp(ta('publish.audience')) }));
    await u.click(await screen.findByRole('option', { name: ta('publish.audiences.all') }));
    expect(within(dialog).getByText(ta('publish.everybody'))).toBeTruthy();
    await u.click(confirmButton(dialog));
    expect(await publishedBody()).toEqual({ version: 4, access: { audience: 'all-authenticated' } });
  });

  it('#990: while the access is being read the dialog offers no confirmation', async () => {
    let open = () => {};
    grantsGate = new Promise<void>((resolve) => (open = resolve));
    grants = [groupGrant()];
    const dialog = await openDialog();
    await within(dialog).findByText(ta('loading'));
    expect(confirmButton(dialog)).toHaveProperty('disabled', true);
    expect(within(dialog).queryByRole('button', { name: new RegExp(ta('publish.audience')) })).toBeNull();
    open();
    await waitFor(() => expect(confirmButton(dialog)).toHaveProperty('disabled', false));
  });

  it('#990: when the access cannot be read there is no confirmation, and it can be read again', async () => {
    grantsStatus = 403;
    grants = [groupGrant()];
    const dialog = await openDialog();
    expect(await within(dialog).findByText(ta('error'))).toBeTruthy();
    expect(confirmButton(dialog)).toHaveProperty('disabled', true);
    grantsStatus = 200;
    await user().click(within(dialog).getByRole('button', { name: ta('retry') }));
    await waitFor(() => expect(confirmButton(dialog)).toHaveProperty('disabled', false));
    await user().click(confirmButton(dialog));
    expect(await publishedBody()).toEqual({ version: 4, access: { audience: 'existing' } });
  });

  it('a refused publish (409 ACCESS_ALL_EXISTS) shows the problem’s own text and keeps the choice', async () => {
    publishStatus = 409;
    publishCode = 'ACCESS_ALL_EXISTS';
    const dialog = await openDialog();
    await chooseSelected(dialog);
    await pickGroup(dialog);
    await user().click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirmPlain') }));
    await waitFor(() => expect(sent('POST', '/api/chapters/c1/publish')).toHaveLength(1));
    const reason = i18n.t('errors:ACCESS_ALL_EXISTS');
    // On the page: the reason, not "Zkontrolujte chyby".
    expect(await screen.findByText(reason)).toBeTruthy();
    expect(screen.queryByText(t('editor.publishFailed.text'))).toBeNull();
    // Publishing again: the dialog still says "selected" with the group, and repeats the reason.
    await user().click(screen.getByRole('button', { name: t('editor.actions.publish') }));
    const again = await screen.findByRole('dialog', { name: t('editor.publishDialog.titlePlain') });
    expect(
      await within(again).findByRole('button', { name: new RegExp(ta('publish.audiences.selected')) }),
    ).toBeTruthy();
    expect(within(again).getByText(ta('target.group', { name: '1. ročník' }))).toBeTruthy();
    expect(within(again).getByRole('alert').textContent).toContain(reason);
  });

  it('what was wrong with the readers, or why they were refused, is not said once the choice changes', async () => {
    publishStatus = 409;
    publishCode = 'ACCESS_ALL_EXISTS';
    const dialog = await openDialog();
    const confirm = () =>
      user().click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirmPlain') }));
    await chooseSelected(dialog);
    await confirm();
    expect(await within(dialog).findByText(ta('publish.required'))).toBeTruthy();
    await pickGroup(dialog);
    expect(within(dialog).queryByText(ta('publish.required'))).toBeNull();
    await confirm();
    await screen.findByText(i18n.t('errors:ACCESS_ALL_EXISTS'));
    await user().click(screen.getByRole('button', { name: t('editor.actions.publish') }));
    const again = await screen.findByRole('dialog', { name: t('editor.publishDialog.titlePlain') });
    expect((await within(again).findByRole('alert')).textContent).toContain(i18n.t('errors:ACCESS_ALL_EXISTS'));
    await user().click(
      within(again).getByRole('button', {
        name: ta('publish.removeChosen', { target: ta('target.group', { name: '1. ročník' }) }),
      }),
    );
    expect(within(again).queryByRole('alert')).toBeNull();
  });

  it('a new chapter refused on publish lands on its edit page with the same choice (not "all signed-in")', async () => {
    publishStatus = 409;
    publishCode = 'ACCESS_ALL_EXISTS';
    await openNew();
    const u = user();
    await u.type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), 'Nová');
    await type({ blocks: [p('p1', 'Text.')] });
    await pickModel(t('editor.models.main'), 'Stehenní kost');
    await u.click(screen.getByRole('button', { name: t('editor.actions.publish') }));
    const dialog = await screen.findByRole('dialog', { name: t('editor.publishDialog.titlePlain') });
    await chooseSelected(dialog);
    await pickGroup(dialog);
    await u.click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirmPlain') }));
    await waitFor(() => expect(currentLocation()).toBe('/chapters/new1/edit'));
    await screen.findByText(i18n.t('errors:ACCESS_ALL_EXISTS'));
    await waitFor(() => expect(editor.props).toBeDefined());
    await u.click(screen.getByRole('button', { name: t('editor.actions.publish') }));
    const again = await screen.findByRole('dialog', { name: t('editor.publishDialog.titlePlain') });
    expect(await within(again).findByText(ta('target.group', { name: '1. ročník' }))).toBeTruthy();
  });

  it('a refused publish for a group deleted meanwhile (422 GROUP_NOT_FOUND) shows that problem', async () => {
    publishStatus = 422;
    publishCode = 'VALIDATION_FAILED';
    publishErrors = [{ pointer: '/access/targets/0/groupId', code: 'GROUP_NOT_FOUND' }];
    const dialog = await openDialog();
    await chooseSelected(dialog);
    await pickGroup(dialog);
    await user().click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirmPlain') }));
    await waitFor(() => expect(sent('POST', '/api/chapters/c1/publish')).toHaveLength(1));
    // The field error's own text (the group cannot be used), not the generic "fill in the marked fields".
    expect(await screen.findByText(ta('add.groupGone'))).toBeTruthy();
  });

  it('"selected" while a direct "all signed-in" grant exists cannot be confirmed (it would be refused)', async () => {
    grants = [allGrant];
    const dialog = await openDialog();
    await within(dialog).findByText(ta('publish.existing', { count: 1 }));
    const confirm = within(dialog).getByRole('button', { name: t('editor.publishDialog.confirmPlain') });
    expect(confirm.hasAttribute('disabled') || confirm.getAttribute('aria-disabled') === 'true').toBe(false);
    await chooseSelected(dialog);
    await within(dialog).findByText(ta('publish.allExists.title'));
    await waitFor(() =>
      expect(confirm.hasAttribute('disabled') || confirm.getAttribute('aria-disabled') === 'true').toBe(true),
    );
  });

  it('a published chapter is saved without the question who reads it (its grants do not change)', async () => {
    await openStored({
      state: 'published',
      subchapterModels: [],
      modelIds: ['femur'],
      content: { blocks: [p('p1', 'Text.')] },
    });
    await type({ blocks: [p('p1', 'Text upravený.')] });
    await user().click(screen.getByRole('button', { name: t('editor.actions.savePublished') }));
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
    expect(screen.queryByText(ta('publish.title'))).toBeNull();
    expect(sent('POST', '/api/chapters/c1/publish')).toHaveLength(0);
  });
});

describe('PV-13: version history, restore, the conflict’s differences and the quizzes of a deleted chapter (#54)', () => {
  it('Historie verzí opens the page over the editor, and a version is restored after a confirmation', async () => {
    await openStored();
    const page = await openHistory();
    const list = await screen.findByRole('list', { name: t('editor.history.list') });
    expect(within(list).getByText(/Verze 2 .*Alice Nováková/)).toBeTruthy();
    // CH-080: every version the history may hold, 20 and 10 named
    expect(sent('GET', '/api/chapters/c1/versions')[0]!.url.searchParams.get('size')).toBe('30');
    expect(sent('POST', '/api/chapters/c1/versions/2/restore')).toHaveLength(0);
    await askRestore(page);
    expect(within(page).getByText(t('editor.history.confirmTitle', { version: 2 }))).toBeTruthy();
    // nothing is sent before the confirmation
    expect(sent('POST', '/api/chapters/c1/versions/2/restore')).toHaveLength(0);
    await user().click(within(page).getByRole('button', { name: t('editor.history.confirm') }));
    await waitFor(() => expect(sent('POST', '/api/chapters/c1/versions/2/restore')).toHaveLength(1));
    expect(sent('POST', '/api/chapters/c1/versions/2/restore')[0]!.url.searchParams.get('version')).toBe('3');
    // the editor starts again from the restored chapter (version 4, its name)
    await waitFor(() => expect(screen.queryByRole('heading', { name: t('editor.history.title') })).toBeNull());
    await waitFor(() =>
      expect(
        (screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }) as HTMLInputElement).value,
      ).toBe('Stehenní kost (dřív)'),
    );
    expect(editor.props!.initial).toEqual(savedVersion2.content);
  });

  it('after a restored version the keyboard is on "Historie verzí" of the editor started again', async () => {
    await openStored();
    const dialog = await openHistory();
    await askRestore(dialog);
    await user().click(within(dialog).getByRole('button', { name: t('editor.history.confirm') }));
    await waitFor(() => expect(editor.props!.initial).toEqual(savedVersion2.content));
    await waitFor(() => expect(screen.queryByRole('heading', { name: t('editor.history.title') })).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: t('editor.actions.history') })),
    );
  });

  it('a co-author stays in the editor after restoring: the answer of a write leaves myRight out', async () => {
    const usual = fetchSpy.getMockImplementation()!;
    onTestFinished(() => void fetchSpy.mockImplementation(usual));
    fetchSpy.mockImplementation(async (input, init) => {
      const res = await usual(input, init);
      if (!String(input).includes('/restore')) return res;
      const { myRight: _, ...body } = (await res.json()) as Record<string, unknown>;
      return json(body);
    });
    await openStored({ ownerId: 'bob-sub', myRight: 'edit' });
    const dialog = await openHistory();
    await askRestore(dialog);
    await user().click(within(dialog).getByRole('button', { name: t('editor.history.confirm') }));
    await waitFor(() =>
      expect(
        (screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }) as HTMLInputElement).value,
      ).toBe('Stehenní kost (dřív)'),
    );
    expect(screen.queryByText(t('editor.notOwner.title'))).toBeNull();
  });

  it('CH-043: the confirmation names the subchapter models the restore removes and does not promise an undo', async () => {
    // saved chapter: "Tělo kosti" (s2) has Holenní kost; version 2 has no headings at all
    await openStored();
    const dialog = await openHistory();
    await askRestore(dialog);
    expect(within(dialog).getByText(t('editor.history.confirmModels', { count: 1, version: 2 }))).toBeTruthy();
    const dropped = within(dialog).getByRole('list', {
      name: t('editor.history.confirmModels', { count: 1, version: 2 }),
    });
    expect(
      within(dropped)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([t('editor.history.confirmModel', { title: 'Tělo kosti', model: 'Holenní kost' })]);
    expect(within(dialog).getByText(t('editor.history.confirmText', { version: 2 }))).toBeTruthy();
    expect(t('editor.history.confirmText', { version: 2 })).not.toMatch(/vrátit/);
  });

  it('#426: names still loading → the confirmation says the name is loading, not that the model is unavailable', async () => {
    batchGate = new Promise<void>(() => undefined);
    await openStored();
    const dialog = await openHistory();
    await askRestore(dialog);
    const dropped = within(dialog).getByRole('list', {
      name: t('editor.history.confirmModels', { count: 1, version: 2 }),
    });
    expect(
      within(dropped)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([t('editor.history.confirmModel', { title: 'Tělo kosti', model: t('editor.models.loading') })]);
  });

  it('#426: a saved model the form removed is still named in the confirmation: loading, then its name', async () => {
    let open!: () => void;
    batchGate = new Promise<void>((resolve) => (open = resolve));
    await openStored();
    // The teacher removes the model of "Tělo kosti" before opening the history: the saved chapter still has it.
    await modelAction(t('editor.models.row', { number: 2, title: 'Tělo kosti' }), t('editor.models.remove'));
    await waitFor(() => expect(within(panelRow('s2')).getByText(t('editor.models.none'))).toBeTruthy());
    const dialog = await openHistory();
    await askRestore(dialog);
    const dropped = () =>
      within(within(dialog).getByRole('list', { name: t('editor.history.confirmModels', { count: 1, version: 2 }) }))
        .getAllByRole('listitem')
        .map((li) => li.textContent);
    expect(dropped()).toEqual([
      t('editor.history.confirmModel', { title: 'Tělo kosti', model: t('editor.models.loading') }),
    ]);
    await act(async () => open());
    await waitFor(() =>
      expect(dropped()).toEqual([t('editor.history.confirmModel', { title: 'Tělo kosti', model: 'Holenní kost' })]),
    );
  });

  it('#426: a removed saved model its own lookup does not find → "Model není dostupný" in the confirmation', async () => {
    await openStored({
      modelIds: ['femur', 'ghost'],
      subchapterModels: [{ headingBlockId: 's2', modelId: 'ghost' }],
    });
    await waitFor(() => expect(within(panelRow('main')).getByText('Stehenní kost')).toBeTruthy());
    await modelAction(t('editor.models.row', { number: 2, title: 'Tělo kosti' }), t('editor.models.remove'));
    const dialog = await openHistory();
    await askRestore(dialog);
    const list = within(dialog).getByRole('list', {
      name: t('editor.history.confirmModels', { count: 1, version: 2 }),
    });
    await waitFor(() =>
      expect(within(list).getByRole('listitem').textContent).toBe(
        t('editor.history.confirmModel', { title: 'Tělo kosti', model: t('editor.models.unknown') }),
      ),
    );
    // asked for alone: the form no longer holds it
    expect(sent('GET', '/api/models/batch').map((c) => c.url.searchParams.getAll('ids'))).toContainEqual(['ghost']);
  });

  it('#426: the removed saved model is asked for only when the history opens, once, alone', async () => {
    await openStored();
    await waitFor(() => expect(within(panelRow('s2')).getByText('Holenní kost')).toBeTruthy());
    await modelAction(t('editor.models.row', { number: 2, title: 'Tělo kosti' }), t('editor.models.remove'));
    await waitFor(() => expect(sent('GET', '/api/models/batch')).toHaveLength(2));
    const asked = () => sent('GET', '/api/models/batch').map((c) => c.url.searchParams.getAll('ids'));
    expect(asked()[1]).toEqual(['femur']);
    await openHistory();
    // the saved model the form removed, alone: the other lookups are the page's own, for its two sides
    await waitFor(() => expect(asked()).toContainEqual(['tibia']));
    expect(asked().filter((ids) => ids.length === 1 && ids[0] === 'tibia')).toHaveLength(1);
  });

  it('#426: the removed saved model\'s own lookup fails → "Model není dostupný" in the confirmation', async () => {
    await openStored();
    await waitFor(() => expect(within(panelRow('s2')).getByText('Holenní kost')).toBeTruthy());
    await modelAction(t('editor.models.row', { number: 2, title: 'Tělo kosti' }), t('editor.models.remove'));
    await waitFor(() => expect(sent('GET', '/api/models/batch')).toHaveLength(2));
    await waitFor(() => expect(within(panelRow('main')).getByText('Stehenní kost')).toBeTruthy());
    // The form's lookup has answered; only the history's lookup of the removed model fails.
    batchStatus = 500;
    const dialog = await openHistory();
    await askRestore(dialog);
    const list = within(dialog).getByRole('list', {
      name: t('editor.history.confirmModels', { count: 1, version: 2 }),
    });
    await waitFor(
      () =>
        expect(within(list).getByRole('listitem').textContent).toBe(
          t('editor.history.confirmModel', { title: 'Tělo kosti', model: t('editor.models.unknown') }),
        ),
      { timeout: 10_000 },
    );
    expect(screen.queryByText(t('editor.models.error'))).toBeNull();
  });

  it('no subchapter model lost → no such warning', async () => {
    await openStored({ subchapterModels: [], modelIds: ['femur'] });
    const dialog = await openHistory();
    await askRestore(dialog);
    expect(within(dialog).getByText(t('editor.history.confirmText', { version: 2 }))).toBeTruthy();
    expect(within(dialog).queryByRole('list', { name: /model/i })).toBeNull();
  });

  it('a restore deletes the local draft; nothing is offered afterwards', async () => {
    await drafts.store!.put('alice-sub:chapter:c1', {
      baseVersion: 3,
      savedAt: Date.now() + 1000,
      body: { name: 'Rozepsaná', description: '', mainModelId: 'femur', subModels: {}, content: threeSubchapters() },
    });
    await openStored();
    await screen.findByRole('button', { name: t('editor.localDraft.restore') });
    const dialog = await openHistory();
    await askRestore(dialog);
    await user().click(within(dialog).getByRole('button', { name: t('editor.history.confirm') }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: t('editor.history.title') })).toBeNull());
    await waitFor(() => expect(drafts.store!.data.size).toBe(0));
    expect(screen.queryByRole('button', { name: t('editor.localDraft.restore') })).toBeNull();
    expect(screen.queryByText(t('editor.localDraft.outdated'))).toBeNull();
  });

  it('unsaved changes: the confirmation says they are lost', async () => {
    await openStored();
    await user().type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), ' II');
    const dialog = await openHistory();
    await askRestore(dialog);
    expect(within(dialog).getByText(new RegExp(t('editor.history.confirmUnsaved')))).toBeTruthy();
  });

  it('a restore over a stale version (409) opens "Kapitola se mezitím změnila"', async () => {
    await openStored();
    restoreStatus = 409;
    const dialog = await openHistory();
    await askRestore(dialog);
    await user().click(within(dialog).getByRole('button', { name: t('editor.history.confirm') }));
    expect(await screen.findByRole('alertdialog', { name: t('editor.conflict.title') })).toBeTruthy();
  });

  const backToEdit = () => screen.getByRole('button', { name: t('editor.actions.backToEdit') });
  const atTheEditor = () =>
    waitFor(() => expect(screen.queryByRole('heading', { name: t('editor.history.title') })).toBeNull());
  /** The notice itself has the keyboard, not something that merely holds it. */
  const holdsFocus = (title: string) =>
    waitFor(() => expect(document.activeElement).toBe(screen.getByText(title).closest('[tabindex]')), {
      timeout: 5_000,
    });

  /** As a browser does, unlike jsdom: nothing under `hidden` takes the focus. */
  function hiddenTakesNoFocus() {
    const { focus } = HTMLElement.prototype;
    const spy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options) {
      if (!this.closest('[hidden]')) focus.call(this, options);
    });
    onTestFinished(() => spy.mockRestore());
  }

  it('a save refused while the versions cover the editor leads back to what blocks it', async () => {
    hiddenTakesNoFocus();
    await openStored({}, testQueryClient(), async () => {
      render(browserRemote(i18n, '/chapters'));
      await act(async () => void (await goTo('/chapters/c1/edit')));
    });
    await user().clear(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }));
    await openHistory();
    // two steps back at once: past the editor, out of the chapter
    await browserStep(-2);
    const leaving = await screen.findByRole('alertdialog', { name: t('editor.leave.title') });
    await user().click(within(leaving).getByRole('button', { name: t('editor.leave.saveDraft') }));
    await atTheEditor();
    await holdsFocus(t('editor.blocked.title'));
    expect(sent('PUT', '/api/chapters/c1')).toHaveLength(0);
  });

  it('"Načíst aktuální verzi" after a conflict of a restore shows the editor with its notice, which has the keyboard', async () => {
    hiddenTakesNoFocus();
    await openStored();
    restoreStatus = 409;
    const page = await openHistory();
    await askRestore(page);
    await user().click(within(page).getByRole('button', { name: t('editor.history.confirm') }));
    const conflict = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
    stored = { ...stored, version: 4 };
    await user().click(within(conflict).getByRole('button', { name: t('editor.conflict.reload') }));
    await atTheEditor();
    await holdsFocus(t('editor.reloaded.title'));
  });

  it('"Zpět k úpravám" of that conflict leads to the editor', async () => {
    await openStored();
    restoreStatus = 409;
    const page = await openHistory();
    await askRestore(page);
    await user().click(within(page).getByRole('button', { name: t('editor.history.confirm') }));
    const conflict = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
    await user().click(within(conflict).getByRole('button', { name: t('editor.conflict.back') }));
    await atTheEditor();
  });

  it('while a restore is on its way the editor takes no typing, and says why', async () => {
    let release!: () => void;
    restoreGate = new Promise<void>((resolve) => (release = resolve));
    await openStored();
    const page = await openHistory();
    await askRestore(page);
    await user().click(within(page).getByRole('button', { name: t('editor.history.confirm') }));
    await user().click(backToEdit());
    await atTheEditor();
    const name = () => screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) });
    expect(name().closest('[inert]')).not.toBeNull();
    expect(screen.getByText(t('editor.history.restoring'))).toBeTruthy();
    for (const button of [t('editor.actions.history'), t('editor.actions.delete')])
      expect(screen.getByRole<HTMLButtonElement>('button', { name: button }).disabled).toBe(true);
    await act(async () => release());
    await waitFor(() => expect((name() as HTMLInputElement).value).toBe('Stehenní kost (dřív)'));
    expect(name().closest('[inert]')).toBeNull();
    expect(screen.queryByText(t('editor.history.restoring'))).toBeNull();
    restoreGate = null;
  });

  it('a draft on offer counts as unsaved changes on the page', async () => {
    await drafts.store!.put('alice-sub:chapter:c1', {
      baseVersion: 3,
      savedAt: Date.now() + 1000,
      body: { name: 'Rozepsaná', description: '', mainModelId: 'femur', subModels: {}, content: threeSubchapters() },
    });
    await openStored();
    await screen.findByRole('button', { name: t('editor.localDraft.restore') });
    await openHistory();
    expect(screen.getByText(t('editor.history.unsaved'))).toBeTruthy();
  });

  it('what was typed just before the page opens is counted as unsaved', async () => {
    await openStored();
    const typed: ChapterContent = { blocks: [p('p1', 'Napsáno těsně před historií.')] };
    // Within the editor's debounce: the page has not heard of the text.
    editor.current = typed;
    editor.pending = () => editor.props!.onChange(typed);
    await openHistory();
    expect(await screen.findByText(t('editor.history.unsaved'))).toBeTruthy();
  });

  it('the history waits for a save on its way', async () => {
    let release!: () => void;
    writeGate = new Promise<void>((resolve) => (release = resolve));
    await openStored({ subchapterModels: [], modelIds: ['femur'], content: { blocks: [p('p1', 'Text.')] } });
    await user().type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), ' II');
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: t('editor.actions.history') }).disabled).toBe(true);
    await act(async () => release());
    writeGate = null;
  });

  it('opened from the editor, "Zpět k úpravám" is the step back: the next Back leaves the editor', async () => {
    await openStored({}, testQueryClient(), async () => {
      render(browserRemote(i18n, '/chapters'));
      await act(async () => void (await goTo('/chapters/c1/edit')));
    });
    await openHistory();
    await user().click(backToEdit());
    await atTheEditor();
    await browserStep(-1);
    await waitFor(() => expect(window.location.pathname).toBe('/chapters'));
  });

  it('CH-069: the preview of a version shows the origin of its pictures', async () => {
    const before = savedVersion2.content;
    savedVersion2.content = {
      blocks: [
        {
          id: 'i1',
          type: 'image',
          data: { file: { url: PICTURE }, alt: 'Lebka', caption: '', credit: { author: 'Jan Novák' } },
        } as never,
      ],
    };
    try {
      await openStored();
      const dialog = await openHistory();
      await waitFor(() =>
        expect(dialog.textContent).toContain(i18n.t('common:origin.authorOf', { name: 'Jan Novák' })),
      );
    } finally {
      savedVersion2.content = before;
    }
  });

  it('Zobrazit rozdíly: my unsaved text against the version saved meanwhile, per subchapter, without a library', async () => {
    await openStored();
    updateStatus = 409;
    const mine = threeSubchapters();
    mine.blocks[3] = p('p2', 'Tělo je rovné.');
    // CH-069: a picture only mine has, with its origin.
    mine.blocks.splice(4, 0, {
      id: 'i9',
      type: 'image',
      data: {
        file: { imageId: 'a'.repeat(24) },
        alt: 'Řez',
        caption: '',
        credit: { author: 'Jan', source: 'Atlas', license: 'own-work' },
      },
    });
    await type(mine);
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
    const reads = sent('GET', '/api/chapters/c1').length;
    // someone saved version 4 meanwhile
    stored = { ...stored, version: 4 };
    await user().click(within(dialog).getByRole('button', { name: t('editor.conflict.showDiff') }));
    const diff = await within(dialog).findByRole('region', { name: t('editor.conflict.diff.label') });
    // only the changed subchapter, with its title and both sides
    expect(within(diff).getByRole('heading', { name: 'Tělo kosti' })).toBeTruthy();
    expect(within(diff).queryByRole('heading', { name: 'Hlavice' })).toBeNull();
    expect(diff.querySelector('del')?.textContent).toContain('Tělo je rovné.');
    expect(diff.querySelector('ins')?.textContent).toContain('Tělo je prohnuté.');
    const lines = [...diff.querySelectorAll('del')].map((line) => line.textContent ?? '');
    for (const line of [
      i18n.t('common:origin.authorOf', { name: 'Jan' }),
      `${i18n.t('common:origin.source')}: Atlas`,
      i18n.t('common:origin.licenceOf', { name: i18n.t('common:origin.ownWork') }),
    ])
      expect(
        lines.some((text) => text.endsWith(line)),
        line,
      ).toBe(true);
    // the saved version was read once more, but the editor kept the unsaved text (it was not restarted with it)
    expect(sent('GET', '/api/chapters/c1').length).toBe(reads + 1);
    expect(screen.getByText(`· ${t('editor.status.dirty')}`)).toBeTruthy();
  });

  it('CH-009: deleting names the linked quizzes: they detach and stay; the history goes too', async () => {
    linkedQuizzes = [
      { id: 'q1', name: 'Kvíz o hlavici' },
      { id: 'q2', name: 'Kvíz o těle' },
    ];
    quizTotal = 12;
    await openStored();
    await user().click(screen.getByRole('button', { name: t('editor.actions.delete') }));
    const dialog = await screen.findByRole('alertdialog', { name: /^Smazat kapitolu „.+“\?$/ });
    expect(await within(dialog).findByText(t('editor.deleteDialog.quizzes', { count: 12 }))).toBeTruthy();
    expect(within(dialog).getByText('Kvíz o hlavici')).toBeTruthy();
    expect(within(dialog).getByText('Kvíz o těle')).toBeTruthy();
    expect(within(dialog).getByText(t('editor.deleteDialog.quizzesMore', { count: 10 }))).toBeTruthy();
    expect(within(dialog).getByText(t('editor.deleteDialog.goes.text'))).toBeTruthy();
    // #681: a short list is part of what is read with the question.
    const read = () =>
      (dialog.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent)
        .join(' ');
    await waitFor(() => expect(read()).toContain('Kvíz o hlavici'));
    const asked = sent('GET', '/api/quizzes')[0]!.url.searchParams;
    expect(asked.getAll('chapterId')).toEqual(['c1']);
  });

  it('CH-009: a chapter without quizzes says nothing about them; the quizzes are not asked for before the dialog opens', async () => {
    await openStored();
    expect(sent('GET', '/api/quizzes')).toHaveLength(0);
    await user().click(screen.getByRole('button', { name: t('editor.actions.delete') }));
    const dialog = await screen.findByRole('alertdialog', { name: /^Smazat kapitolu „.+“\?$/ });
    await waitFor(() => expect(sent('GET', '/api/quizzes')).toHaveLength(1));
    expect(within(dialog).queryByText(/navázan/i)).toBeNull();
  });
});

describe('ADR 0010 R106, O1, O3 (#394): the co-author in the editor', () => {
  it('a co-author (myRight edit) gets the editor with History, but no Delete and no Publish of a draft', async () => {
    await openStored({ ownerId: 'dana-sub', myRight: 'edit' });
    expect(screen.queryByText(t('editor.notOwner.title'))).toBeNull();
    expect(screen.getByRole('button', { name: t('editor.actions.history') })).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('editor.actions.delete') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('editor.actions.publish') })).toBeNull();
    expect(screen.getByRole('button', { name: t('editor.actions.saveDraft') })).toBeTruthy();
  });

  it('a co-author saves a published chapter (it stays published, nothing is published again)', async () => {
    await openStored({ ownerId: 'dana-sub', myRight: 'edit', state: 'published' });
    expect(screen.getByRole('button', { name: t('editor.actions.savePublished') })).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('editor.actions.delete') })).toBeNull();
  });

  it('a share collaborator gets no editor (share is no right to edit)', async () => {
    stored = null;
    await act(async () => {
      stored = { id: 'c1', name: 'Cizí', version: 1, ownerId: 'dana-sub', myRight: 'share', content: { blocks: [] } };
      render(remote(i18n, '/chapters/c1/edit'));
    });
    expect(await screen.findByText(t('editor.notOwner.title'))).toBeTruthy();
  });

  it('the right taken away before the save (403, T-B7-15): the co-author is told so and her text stays in the editor', async () => {
    await openStored({ ownerId: 'dana-sub', myRight: 'edit' });
    updateStatus = 403;
    await type(threeSubchapters());
    const typed = editor.current;
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    expect(await screen.findByText(t('editor.saveForbidden'))).toBeTruthy();
    expect(screen.getByText(t('editor.saveFailed'))).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: t('editor.title.edit') })).toBeTruthy();
    expect(editor.current).toEqual(typed);
  });

  it('the sentence is only for a refused save of a stored chapter: a 500 on that save says it is ours', async () => {
    await openStored({ ownerId: 'dana-sub', myRight: 'edit' });
    updateStatus = 500;
    await type(threeSubchapters());
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    expect(await screen.findByText(i18n.t('common:saveServerFault'))).toBeTruthy();
    expect(screen.queryByText(t('editor.saveForbidden'))).toBeNull();
  });

  it('a save over the rate limit (429, no problem body) says the server is busy and keeps the text', async () => {
    await openStored();
    updateStatus = 429;
    await type(threeSubchapters());
    const typed = editor.current;
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    expect(await screen.findByText(i18n.t('common:serverBusy'))).toBeTruthy();
    expect(editor.current).toEqual(typed);
  });

  it('a 403 on creating a new chapter gets the generic text (nothing was being edited)', async () => {
    createStatus = 403;
    await openNew();
    await user().type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), 'Stehenní kost');
    await type(threeSubchapters());
    await pickModel(t('editor.models.main'), 'Stehenní kost');
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await waitFor(() => expect(sent('POST', '/api/chapters')).toHaveLength(1));
    expect(await screen.findByText(t('editor.saveFailed'))).toBeTruthy();
    expect(screen.queryByText(t('editor.saveForbidden'))).toBeNull();
  });

  it('a 403 on deleting keeps the problem’s own text, not the sentence about unsaved changes', async () => {
    deleteStatus = 403;
    await openStored();
    await user().click(screen.getByRole('button', { name: t('editor.actions.delete') }));
    const dialog = await screen.findByRole('alertdialog', { name: /^Smazat kapitolu „.+“\?$/ });
    await user().click(within(dialog).getByRole('button', { name: t('editor.deleteDialog.confirm') }));
    await waitFor(() => expect(sent('DELETE', '/api/chapters/c1')).toHaveLength(1));
    expect(await screen.findByText(t('editor.deleteFailed'))).toBeTruthy();
    expect(screen.queryByText(t('editor.saveForbidden'))).toBeNull();
  });

  it('the history says who saved each version by name (O3): "Uložil(a): Alice Nováková"', async () => {
    await openStored({ ownerId: 'dana-sub', myRight: 'edit' });
    const dialog = await openHistory();
    expect(dialog).toBeTruthy();
    const list = await screen.findByRole('list', { name: t('editor.history.list') });
    expect(list.textContent).toContain(
      t('editor.history.item', { version: 2, when: '', who: 'Alice Nováková' }).split(' · ').at(-1),
    );
    expect(list.textContent).not.toContain('alice-sub');
  });
});

describe('the edited chapter is read once (#523)', () => {
  const nameField = () => screen.findByRole<HTMLInputElement>('textbox', { name: new RegExp(t('editor.basics.name')) });
  const saveDraft = async () => user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
  afterEach(() => {
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
  });

  it('focus, reconnect or another read of the chapter keeps unsaved work; saving shows the 409 dialog, which loads the current version', async () => {
    const queryClient = shellQueryClient();
    await openStored({}, queryClient);
    const u = user();
    await u.type(await nameField(), ' moje');
    const mine = threeSubchapters();
    mine.blocks[3] = p('p2', 'Tělo je rovné.');
    await type(mine);
    const started = editor.props!.initial;

    stored = { ...stored, name: 'Kost od Dany', version: 4 };
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(await nameField()).toHaveProperty('value', 'Stehenní kost moje');
    // Another component reads the same chapter (the reader's query): its answer does not reach the form either.
    await act(() => queryClient.query(getGetChapterQueryOptions('c1')));
    expect(await nameField()).toHaveProperty('value', 'Stehenní kost moje');
    // The rich-text editor was not started again, so it still holds the unsaved text.
    expect(editor.props!.initial).toBe(started);
    expect(screen.getByText(`· ${t('editor.status.dirty')}`)).toBeTruthy();

    updateStatus = 409;
    await saveDraft();
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
    expect(sent('PUT', '/api/chapters/c1')[0]!.body).toMatchObject({ version: 3, content: mine });
    await u.click(within(dialog).getByRole('button', { name: t('editor.conflict.reload') }));
    await waitFor(async () => expect(await nameField()).toHaveProperty('value', 'Kost od Dany'));
    updateStatus = 200;
    editor.current = threeSubchapters();
    await saveDraft();
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(2));
    expect(sent('PUT', '/api/chapters/c1')[1]!.body).toMatchObject({ version: 4 });
  });

  it.each([200, 409])(
    '#559: after a save answered %d the reader’s old copy is gone, not shown again',
    async (status) => {
      const queryClient = shellQueryClient();
      const pageKey = getGetChapterQueryKey('c1');
      const listKey = ['/api/chapters', { page: 0 }];
      queryClient.setQueryData(pageKey, { id: 'c1', name: 'Stehenní kost', version: 3 } as never);
      queryClient.setQueryData(listKey, { elements: [] });
      await openStored({}, queryClient);
      updateStatus = status;
      await user().type(await nameField(), ' 2');
      // Whatever reads it after the write is held: only the copy from before could be shown.
      const usual = fetchSpy.getMockImplementation()!;
      onTestFinished(() => void fetchSpy.mockImplementation(usual));
      let written = false;
      fetchSpy.mockImplementation(async (input, init) => {
        if (written && (init?.method ?? 'GET') === 'GET') return new Promise<Response>(() => undefined);
        written ||= init?.method === 'PUT';
        return usual(input, init);
      });
      await saveDraft();
      await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
      await waitFor(() => expect(queryClient.getQueryData(pageKey)).toBeUndefined());
      expect(queryClient.getQueryData(listKey)).toBeUndefined();
    },
  );

  it.each([503, 404, 403])('after a conflict the read is answered %d: the form and its text stay', async (status) => {
    await openStored({}, shellQueryClient());
    const u = user();
    await u.type(await nameField(), ' moje');
    updateStatus = 409;
    await saveDraft();
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
    readStatus = status;
    await u.click(within(dialog).getByRole('button', { name: t('editor.conflict.reload') }));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByText('not found')).toBeNull();
    expect(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')), hidden: true })).toHaveProperty(
      'value',
      'Stehenní kost moje',
    );
  });

  it('opening the editor reads the chapter again, whatever the reader or an earlier edit left in the cache', async () => {
    const queryClient = shellQueryClient();
    // The reader the teacher came from has the chapter cached; someone saved a newer version since.
    queryClient.setQueryData(getGetChapterQueryKey('c1'), {
      id: 'c1',
      name: 'Stará kost',
      state: 'draft',
      ownerId: 'alice-sub',
      version: 2,
      content: { blocks: [] },
    } as never);
    const opened = openStored({}, queryClient);
    // The first form shown is the current one: an old one would take the first keystrokes and then be replaced.
    expect(await nameField()).toHaveProperty('value', 'Stehenní kost');
    await opened;
    cleanup();
    // Leaving drops the editor's copy in the next task, long before a person could open the editor again.
    await waitFor(() => expect(queryClient.getQueryData(editorQueryKey(getGetChapterQueryKey('c1')))).toBeUndefined());
    const reopened = openStored({ name: 'Kost od Dany', version: 4 }, queryClient);
    expect(await nameField()).toHaveProperty('value', 'Kost od Dany');
    await reopened;
  });

  it('a save whose publish was refused moves the form to the version it stored', async () => {
    await openStored();
    publishStatus = 422;
    const u = user();
    await u.type(await nameField(), '!');
    await u.click(screen.getByRole('button', { name: t('editor.actions.publish') }));
    const dialog = await screen.findByRole('dialog', { name: t('editor.publishDialog.title') });
    stored = { ...stored, name: 'Stehenní kost!', version: 4 };
    await u.click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirm') }));
    await screen.findByText(t('editor.publishFailed.title'));
    await waitFor(() => expect(screen.queryByText(`· ${t('editor.status.dirty')}`)).toBeNull());
    await saveDraft();
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(2));
    expect(sent('PUT', '/api/chapters/c1').map((c) => (c.body as { version: number }).version)).toEqual([3, 4]);
  });

  const restoreVersion2 = async () => {
    const u = user();
    const dialog = await openHistory(u);
    await askRestore(dialog, u);
    await u.click(within(dialog).getByRole('button', { name: t('editor.history.confirm') }));
    await waitFor(() => expect(sent('POST', '/api/chapters/c1/versions/2/restore')).toHaveLength(1));
  };

  it('a restored version replaces the reader’s cached copy as well as the form', async () => {
    const queryClient = shellQueryClient();
    const pageKey = getGetChapterQueryKey('c1');
    queryClient.setQueryData(pageKey, { id: 'c1', name: 'Stehenní kost', version: 3 } as never);
    await openStored({}, queryClient);
    await restoreVersion2();
    await waitFor(async () => expect(await nameField()).toHaveProperty('value', savedVersion2.name));
    expect(queryClient.getQueryData(pageKey)).toMatchObject({ name: savedVersion2.name, version: 4 });
  });

  it('#559: a restore with no copy on the page writes none: the write’s answer lacks `myRight`', async () => {
    const queryClient = shellQueryClient();
    await openStored({}, queryClient);
    await restoreVersion2();
    await waitFor(async () => expect(await nameField()).toHaveProperty('value', savedVersion2.name));
    expect(queryClient.getQueryData(getGetChapterQueryKey('c1'))).toBeUndefined();
  });

  it('a restore answered after the editor was left does not start the next editor: it reads the chapter again', async () => {
    const queryClient = shellQueryClient();
    const pageKey = getGetChapterQueryKey('c1');
    await openStored({}, queryClient);
    let answer = () => {};
    restoreGate = new Promise((resolve) => (answer = resolve));
    await restoreVersion2();
    cleanup();
    await waitFor(() => expect(queryClient.getQueryState(editorQueryKey(pageKey))).toBeUndefined());
    answer();
    // The late answer was taken.
    await waitFor(() => expect(stored!['version']).toBe(4));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(queryClient.getQueryData(pageKey)).toBeUndefined();
    const reopened = openStored({ name: 'Kost od Dany', version: 9 }, queryClient);
    expect(await nameField()).toHaveProperty('value', 'Kost od Dany');
    await reopened;
  });
});

describe('a save or publish that ends after the author left the editor (#574)', () => {
  const nameField = () => screen.getByRole<HTMLInputElement>('textbox', { name: new RegExp(t('editor.basics.name')) });
  // As in the #248 tests: the publish dialog needs frames that take a real turn.
  beforeEach(() => {
    vi.stubGlobal(
      'requestAnimationFrame',
      (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number,
    );
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  });
  afterEach(() => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 0));
  });

  /** Opens c1, saves or publishes it and holds the answer; returns what lets it through. */
  async function startAndHold(publish: boolean) {
    let open!: () => void;
    writeGate = new Promise<void>((resolve) => (open = resolve));
    await openStored({ subchapterModels: [], modelIds: ['femur'], content: { blocks: [p('p1', 'Text.')] } });
    // Unsaved text, so that the save stores a copy of this editor: only the end of the save takes it away.
    await user().type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.description')) }), 'x');
    // The models' names are read: a save before that is refused as not checked yet.
    await areasRead();
    await user().click(
      screen.getByRole('button', { name: t(publish ? 'editor.actions.publish' : 'editor.actions.saveDraft') }),
    );
    if (publish) {
      const dialog = await screen.findByRole('dialog', { name: t('editor.publishDialog.titlePlain') });
      // The dialog's chunk and the grants are loaded: only then does its button publish.
      await within(dialog).findByText(i18n.t('access:publish.quizzes'));
      await user().click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirmPlain') }));
    }
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));

    return open;
  }

  it.each([
    { what: 'a save', publish: false, status: 200, tone: 'success', title: 'editor.toast.saved' },
    { what: 'a publish', publish: true, status: 200, tone: 'success', title: 'editor.toast.published' },
    { what: 'a refused publish', publish: true, status: 409, tone: 'warning', title: 'editor.publishFailed.title' },
    {
      what: "a publish after someone else's change",
      publish: true,
      status: 409,
      code: 'VERSION_CONFLICT',
      tone: 'warning',
      title: 'editor.publishConflict.title',
    },
    {
      what: 'a publish whose answer is lost',
      publish: true,
      status: 0,
      read: 500,
      tone: 'warning',
      title: 'editor.publishUnknown.title',
    },
    {
      what: 'a publish met by an outage',
      publish: true,
      status: 503,
      read: 500,
      tone: 'warning',
      title: 'editor.publishUnknown.title',
    },
    {
      what: 'a publish that timed out',
      publish: true,
      status: 408,
      read: 500,
      tone: 'warning',
      title: 'editor.publishUnknown.title',
    },
  ])(
    '$what: the author stays in the other editor with the typed text, and a message says what happened',
    async ({ publish, status, code, read, tone, title }) => {
      grants = [{ id: 'a0', target: { type: 'all-authenticated' }, origin: { type: 'direct' }, active: true }];
      publishStatus = status;
      if (code) publishCode = code;
      const open = await startAndHold(publish);
      editor.current = { blocks: [] };
      await act(async () => void (await goTo('/chapters/new')));
      await screen.findByRole('heading', { level: 1, name: t('editor.title.create') });
      await user().type(nameField(), 'Jiná');
      vi.mocked(showToast).mockClear();
      readStatus = read ?? 0;
      await act(async () => open());

      await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ tone, title: t(title) })));
      expect(vi.mocked(showToast).mock.calls.at(-1)![0].description).toBe('Stehenní kost');
      expect(currentLocation()).toBe('/chapters/new');
      expect(nameField().value).toBe('Jiná');
      expect(screen.queryByRole('alertdialog')).toBeNull();
      await waitFor(() => expect(items().includes('alice-sub:chapter:c1')).toBe(false));
    },
  );

  it('with the editor open the success message is as before, without the name', async () => {
    await openStored();
    vi.mocked(showToast).mockClear();
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await waitFor(() => expect(showToast).toHaveBeenCalled());
    expect(vi.mocked(showToast).mock.calls).toStrictEqual([[{ tone: 'success', title: t('editor.toast.saved') }]]);
  });

  it.each([
    { what: 'a save', publish: false, status: 200 },
    { what: 'a publish', publish: true, status: 200 },
    { what: 'a refused publish', publish: true, status: 409 },
  ])(
    '$what, the same chapter opened again meanwhile: the typed text stays, and saving it meets the 409',
    async ({ publish, status }) => {
      publishStatus = status;
      const answer = fetchSpy.getMockImplementation()!;
      // The server's version check: a write moves the version on, a save from an older one is refused.
      fetchSpy.mockImplementation(async (input, init) => {
        const path = new URL(String(input), 'https://app').pathname;
        const method = init?.method ?? 'GET';
        if (method === 'GET' || !path.startsWith('/api/chapters/c1')) return answer(input, init);
        const body = JSON.parse(String(init!.body)) as { version: number; name?: string };
        calls.push({ method, url: new URL(path, 'https://app'), body, headers: new Headers() });
        await writeGate;
        if (body.version !== stored!['version']) return problem(409, 'VERSION_CONFLICT');
        if (path.endsWith('/publish') && publishStatus !== 200) return problem(publishStatus, publishCode);
        stored = { ...stored, ...(body.name ? { name: body.name } : {}), version: body.version + 1 };
        return json(path.endsWith('/publish') ? { chapter: stored, warnings: [] } : stored);
      });
      try {
        const open = await startAndHold(publish);
        await act(async () => void (await goTo('/chapters/new')));
        await screen.findByRole('heading', { level: 1, name: t('editor.title.create') });
        editor.current = stored!['content'] as ChapterContent;
        await act(async () => void (await goTo('/chapters/c1/edit')));
        await screen.findByRole('heading', { level: 1, name: t('editor.title.edit') });
        await user().type(await screen.findByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), ' moje');
        vi.mocked(showToast).mockClear();
        await act(async () => open());
        await waitFor(() => expect(showToast).toHaveBeenCalled());
        // Long enough for a read that the end of the save would have started.
        await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
        expect(nameField().value).toBe('Stehenní kost moje');

        const saved = stored!['version'];
        await areasRead();
        await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
        expect(await screen.findByRole('alertdialog', { name: t('editor.conflict.title') })).toBeTruthy();
        expect(sent('PUT', '/api/chapters/c1').at(-1)!.body).toMatchObject({ version: 3 });
        expect(stored).toMatchObject({ name: 'Stehenní kost', version: saved });
      } finally {
        fetchSpy.mockImplementation(answer);
      }
    },
  );
});

/** #1050: the author closes the dialog of the ended sign-in, so the waiting request gets its 401; then signs in again. */
async function giveUpSigningIn() {
  await new Promise((resolve) => setTimeout(resolve, 100));
  getAuthClient().dismissReauthentication();
  await new Promise((resolve) => setTimeout(resolve, 100));
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
}

describe('a save that fails after the author left the editor (#584)', () => {
  const nameField = () => screen.getByRole<HTMLInputElement>('textbox', { name: new RegExp(t('editor.basics.name')) });
  const record = () => written('alice-sub:chapter:c1')?.body as { name: string } | undefined;
  const fake = fetchSpy.getMockImplementation()!;
  afterEach(() => void fetchSpy.mockImplementation(fake));

  /** Holds `method path`, leaves for a new chapter, then lets it end with `reply`. */
  async function leaveBeforeTheAnswer(method: string, path: string, reply: () => Response, run: () => Promise<void>) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fetchSpy.mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'https://app');
      if ((init?.method ?? 'GET') !== method || url.pathname !== path) return fake(input, init);
      calls.push({ method, url, body: undefined, headers: new Headers() });
      await gate;
      return reply();
    });
    await run();
    await waitFor(() => expect(sent(method, path)).toHaveLength(1));
    await act(async () => void (await goTo('/chapters/new')));
    await screen.findByRole('heading', { level: 1, name: t('editor.title.create') });
    vi.mocked(showToast).mockClear();
    return async () => {
      await act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    };
  }

  const save = async () => {
    await openStored({ subchapterModels: [], modelIds: ['femur'], content: { blocks: [p('p1', 'Text.')] } });
    await areasRead();
    await user().type(nameField(), ' nově');
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
  };
  const lost = (): Response => {
    throw new TypeError('Failed to fetch');
  };

  it('a save that succeeds late: what was typed in the editor opened meanwhile is still offered', async () => {
    let answer!: () => Promise<Response>;
    const open = await leaveBeforeTheAnswer(
      'PUT',
      '/api/chapters/c1',
      () => answer() as unknown as Response,
      async () => {
        await save();
        answer = () => fake(new URL('/api/chapters/c1', 'https://app'), { method: 'PUT', body: '{}' });
      },
    );
    await act(async () => void (await goTo('/chapters/c1/edit')));
    await screen.findByRole('button', { name: t('editor.localDraft.restore') });
    await user().type(nameField(), ' jinak');
    await act(async () => void window.dispatchEvent(new Event('pagehide')));
    expect(record()?.name).toBe('Stehenní kost jinak');
    await open();
    await waitFor(() => expect(written('alice-sub:chapter:c1')).toMatchObject({ kept: true }));
  });

  it.each([
    { what: 'refused', reply: () => problem(422, 'X'), title: 'editor.left.notSaved' },
    {
      what: 'met by someone else’s change',
      reply: () => problem(409, 'VERSION_CONFLICT'),
      title: 'editor.left.saveConflict',
    },
    { what: 'without an answer', reply: lost, title: 'editor.left.notSaved' },
    { what: 'met by an outage', reply: () => problem(503, 'X'), title: 'editor.left.notSaved' },
    {
      what: 'without an answer or a readable chapter',
      reply: () => ((readStatus = 500), lost()),
      title: 'editor.left.saveUnknown',
    },
    {
      what: 'without an answer, then signed out (#1050)',
      reply: () => ((readStatus = 401), lost()),
      title: 'editor.left.saveUnknown',
    },
  ])('a save $what: a warning names the chapter, and its draft is offered again', async ({ reply, title }) => {
    const open = await leaveBeforeTheAnswer('PUT', '/api/chapters/c1', reply, save);
    await open();
    await act(giveUpSigningIn);
    await waitFor(() =>
      expect(vi.mocked(showToast).mock.calls).toStrictEqual([
        [{ tone: 'warning', title: t(title), description: t('editor.left.draft', { name: 'Stehenní kost nově' }) }],
      ]),
    );
    expect(record()?.name).toBe('Stehenní kost nově');
    readStatus = 0;
    await act(async () => void (await goTo('/chapters/c1/edit')));
    await user().click(await screen.findByRole('button', { name: t('editor.localDraft.restore') }));
    expect(nameField().value).toBe('Stehenní kost nově');
  });

  const restore = async () => {
    await openStored();
    const dialog = await openHistory();
    await askRestore(dialog);
    await user().click(within(dialog).getByRole('button', { name: t('editor.history.confirm') }));
  };
  const restored = () => json({ ...stored, name: 'Stehenní kost (dřív)', version: 4 });
  const title = () => t('editor.history.restored', { version: 2 });

  it('a restore that ends after the same chapter was opened again keeps what is typed there', async () => {
    const open = await leaveBeforeTheAnswer('POST', '/api/chapters/c1/versions/2/restore', restored, restore);
    await act(async () => void (await goTo('/chapters/c1/edit')));
    await screen.findByRole('heading', { level: 1, name: t('editor.title.edit') });
    await user().type(await screen.findByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), ' moje');
    await open();
    await waitFor(() =>
      expect(vi.mocked(showToast).mock.calls).toStrictEqual([
        [
          {
            tone: 'success',
            title: title(),
            description: t('editor.left.restoredOpen', { name: 'Stehenní kost (dřív)' }),
          },
        ],
      ]),
    );
    expect(nameField().value).toBe('Stehenní kost moje');
  });

  it('a restore that ends elsewhere names the chapter', async () => {
    const open = await leaveBeforeTheAnswer('POST', '/api/chapters/c1/versions/2/restore', restored, restore);
    await open();
    await waitFor(() =>
      expect(vi.mocked(showToast).mock.calls).toStrictEqual([
        [{ tone: 'success', title: title(), description: 'Stehenní kost (dřív)' }],
      ]),
    );
  });
});

describe('#815: the notice of what blocks a save takes the focus once it is on the page', () => {
  const usual = fetchSpy.getMockImplementation()!;
  afterEach(() => void fetchSpy.mockImplementation(usual));

  /** A frame may come before React has put the notice on the page (WebKit): here it always does. */
  const frameAtOnce = () =>
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => (callback(0), 0));

  async function saveAndLook() {
    const frame = frameAtOnce();
    onTestFinished(() => frame.mockRestore());
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    const notice = await screen.findByText(t('editor.blocked.title'));
    await waitFor(() => expect(document.activeElement?.contains(notice)).toBe(true));
    expect(document.activeElement).not.toBe(document.body);
  }

  it('refused by the check of the editor', async () => {
    await openStored({ subchapterModels: [], modelIds: ['femur'], content: { blocks: [p('p1', 'Text.')] } });
    await areasRead();
    await user().clear(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }));
    await saveAndLook();
    expect(sent('PUT', '/api/chapters/c1')).toHaveLength(0);
  });

  it('and again when the next press is refused', async () => {
    await openStored({ subchapterModels: [], modelIds: ['femur'], content: { blocks: [p('p1', 'Text.')] } });
    await areasRead();
    const name = screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) });
    await user().clear(name);
    await saveAndLook();
    await user().click(name);
    expect(document.activeElement).toBe(name);
    await saveAndLook();
  });

  /** A press that the check refuses, with the frames held back: they run only when the test says so. */
  async function refusedWithFramesHeld() {
    await openStored({ subchapterModels: [], modelIds: ['femur'], content: { blocks: [p('p1', 'Text.')] } });
    await areasRead();
    await user().clear(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }));
    const waiting = new Map<number, FrameRequestCallback>();
    let next = 0;
    const spies = [
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((run) => (waiting.set(++next, run), next)),
      vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => void waiting.delete(id)),
    ];
    onTestFinished(() => spies.forEach((spy) => spy.mockRestore()));
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    const notice = await screen.findByText(t('editor.blocked.title'));
    const run = () => act(() => [...waiting.values()].forEach((frame) => frame(0)));
    return { notice, run, waiting };
  }

  // WebKit does not scroll to a node that has not been laid out: the focus waits for a frame.
  it('not in the commit that put it on the page', async () => {
    const { notice, run } = await refusedWithFramesHeld();
    expect(document.activeElement?.contains(notice) && document.activeElement !== document.body).toBe(false);
    run();
    expect(document.activeElement?.contains(notice)).toBe(true);
  });

  it('and no frame is left behind by an editor that is gone', async () => {
    const { waiting } = await refusedWithFramesHeld();
    cleanup();
    expect(waiting.size).toBe(0);
  });

  it('refused by the server (422)', async () => {
    fetchSpy.mockImplementation(async (input, init) =>
      init?.method === 'PUT'
        ? problem(422, 'VALIDATION_FAILED', [{ field: 'content', code: 'CHAPTER_CONTENT_EMPTY' }])
        : usual(input, init),
    );
    await openStored({ subchapterModels: [], modelIds: ['femur'], content: { blocks: [p('p1', 'Text.')] } });
    await areasRead();
    await saveAndLook();
  });
});

describe('what the editor says after a publish that did not end well', () => {
  const nameField = () => screen.getByRole<HTMLInputElement>('textbox', { name: new RegExp(t('editor.basics.name')) });
  const usual = fetchSpy.getMockImplementation()!;
  afterEach(() => void fetchSpy.mockImplementation(usual));

  /** The save is stored as version 4; `after` is what the server holds once the publish has been tried. */
  function publishEndsWith(answer: () => Response, after: Record<string, unknown> = {}) {
    fetchSpy.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'https://app').pathname;
      const method = init?.method ?? 'GET';
      if (path === '/api/chapters/c1' && method === 'PUT') {
        stored = { ...stored, version: 4 };
        await usual(input, init);
        return json(stored);
      }
      if (path === '/api/chapters/c1/publish') {
        calls.push({ method, url: new URL(path, 'https://app'), body: null, headers: new Headers() });
        stored = { ...stored, ...after };
        return answer();
      }
      return usual(input, init);
    });
  }
  const refused = () => problem(422, 'MODEL_NOT_PUBLISHED');
  const lost = (): Response => {
    throw new TypeError('Failed to fetch');
  };
  const open = (chapter: Record<string, unknown> = {}) =>
    openStored({ subchapterModels: [], modelIds: ['femur'], content: { blocks: [p('p1', 'Text.')] }, ...chapter });
  async function publish() {
    await areasRead();
    await user().click(screen.getByRole('button', { name: t('editor.actions.publish') }));
    const dialog = await screen.findByRole('dialog', { name: t('editor.publishDialog.titlePlain') });
    await within(dialog).findByText(i18n.t('access:publish.quizzes'));
    await user().click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirmPlain') }));
  }
  const failedTitle = () => screen.queryByText(t('editor.publishFailed.title'));

  it('#591: after a refused publish the focus is at the notice, which is not read a second time', async () => {
    publishEndsWith(refused);
    await open();
    await publish();
    const notice = await screen.findByText(t('editor.publishFailed.title'));
    await waitFor(() => expect(document.activeElement?.contains(notice)).toBe(true));
    expect(document.activeElement).not.toBe(document.body);
    expect(notice.closest('[role="alert"]')).toBeNull();
  });

  it('#575: the notice of a refused publish does not come back over a changed version', async () => {
    publishEndsWith(refused);
    await open();
    await publish();
    await screen.findByText(t('editor.publishFailed.title'));
    await act(async () => void (await goTo('/chapters/new')));
    await screen.findByRole('heading', { level: 1, name: t('editor.title.create') });
    stored = { ...stored, name: 'Změněná', version: 9 };
    await act(async () => void (await goTo(-1)));
    await waitFor(() => expect(nameField().value).toBe('Změněná'));
    expect(failedTitle()).toBeNull();
  });

  it('#582: a publish whose answer is lost but which is stored ends as published', async () => {
    grants = [{ id: 'a0', target: { type: 'all-authenticated' }, origin: { type: 'direct' }, active: true }];
    publishEndsWith(lost, { version: 5, state: 'published' });
    await open();
    vi.mocked(showToast).mockClear();
    await publish();
    await waitFor(() => expect(currentLocation()).toBe('/chapters/c1'));
    expect(vi.mocked(showToast).mock.calls).toStrictEqual([[{ tone: 'success', title: t('editor.toast.published') }]]);
  });

  it('#582: a publish that was not stored is reported as not published', async () => {
    publishEndsWith(lost);
    await open();
    await publish();
    expect(await screen.findByText(t('editor.publishFailed.title'))).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it.each([
    { what: '#599: a publish refused for a version conflict', answer: () => problem(409, 'VERSION_CONFLICT') },
    { what: '#582: a lost publish followed by a change of someone else', answer: lost },
  ])('$what: the chapter is saved and changed since, the current version is offered', async ({ answer }) => {
    publishEndsWith(answer, { version: 6, name: 'Cizí', state: 'published' });
    await open();
    await user().type(nameField(), ' moje');
    await publish();
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
    expect(dialog.textContent).toContain(t('editor.publishConflict.text', { who: 'other' }));
    expect(failedTitle()).toBeNull();
    await user().click(within(dialog).getByRole('button', { name: t('editor.conflict.reload') }));
    await waitFor(() => expect(nameField().value).toBe('Cizí'));
    expect(failedTitle()).toBeNull();
  });

  it('#582: when the chapter cannot be read after a lost publish, the result is called unknown', async () => {
    publishEndsWith(() => {
      readStatus = 500;
      return lost();
    });
    await open();
    await publish();
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.publishUnknown.title') });
    expect(dialog.textContent).toContain(t('editor.publishUnknown.text'));
    expect(failedTitle()).toBeNull();
    await user().click(within(dialog).getByRole('button', { name: t('editor.conflict.back') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    // The same dialog's text does not stay for a later conflict of a save.
    fetchSpy.mockImplementation(usual);
    readStatus = 0;
    updateStatus = 409;
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    expect((await screen.findByRole('alertdialog', { name: t('editor.conflict.title') })).textContent).toContain(
      t('editor.conflict.text', { who: 'other' }),
    );
  });

  it('#599: a new chapter changed before its publish stays on its edit page, which loads the change; no second create', async () => {
    publishStatus = 409;
    publishCode = 'VERSION_CONFLICT';
    await openNew();
    const u = user();
    await u.type(nameField(), 'Nová');
    await pickModel(t('editor.models.main'), 'Stehenní kost');
    await type({ blocks: [p('p1', 'Text.')] });
    await areasRead();
    await u.click(screen.getByRole('button', { name: t('editor.actions.publish') }));
    const dialog = await screen.findByRole('dialog', { name: t('editor.publishDialog.titlePlain') });
    await within(dialog).findByText(i18n.t('access:publish.quizzes'));
    await u.click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirmPlain') }));
    const conflict = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
    await waitFor(() => expect(currentLocation()).toBe('/chapters/new1/edit'));
    await u.click(within(conflict).getByRole('button', { name: t('editor.conflict.reload') }));
    expect(failedTitle()).toBeNull();
    expect(sent('POST', '/api/chapters')).toHaveLength(1);
  });

  it('#591: after "Obnovit" the focus is at the notice that the draft was restored', async () => {
    await drafts.store!.put('alice-sub:chapter:c1', {
      baseVersion: 3,
      savedAt: Date.now() + 1000,
      body: {
        name: 'Rozepsaná',
        description: '',
        mainModelId: 'femur',
        subModels: {},
        content: threeSubchapters(),
      },
    });
    await openStored();
    const restore = await screen.findByRole('button', { name: t('editor.localDraft.restore') });
    restore.focus();
    await user().keyboard('{Enter}');
    const notice = await screen.findByText(t('editor.restored.title'));
    await waitFor(() => expect(document.activeElement?.contains(notice)).toBe(true));
    expect(document.activeElement).not.toBe(document.body);
  });

  const now = () => new Date(Date.now() - 5).toISOString();
  const someoneElse = () => (stored = { ...stored, name: 'Cizí', version: 9, updated: now() });
  /** The text is typed and already stored locally, some time before anybody else saves. */
  async function typeAndStore() {
    await user().type(nameField(), ' moje');
    act(() => void window.dispatchEvent(new Event('pagehide')));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  }
  const saveDraft = () => user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
  async function deleteIt() {
    await user().click(screen.getByRole('button', { name: t('editor.actions.delete') }));
    const dialog = await screen.findByRole('alertdialog', { name: /^Smazat kapitolu „.+“\?$/ });
    await user().click(within(dialog).getByRole('button', { name: t('editor.deleteDialog.confirm') }));
  }
  const conflictDialog = () => screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
  /** Every write and delete of c1 answers 409, someone else having saved. */
  function writesConflict() {
    fetchSpy.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'https://app').pathname;
      if (path === '/api/chapters/c1' && (init?.method === 'PUT' || init?.method === 'DELETE')) {
        someoneElse();
        return problem(409, 'VERSION_CONFLICT');
      }
      return usual(input, init);
    });
  }

  it.each(['a save', 'a delete', 'a publish changed since', 'a publish of unknown result'])(
    'B1: after %s the typed text is offered again over the current version',
    async (what) => {
      if (what === 'a save' || what === 'a delete') writesConflict();
      else
        publishEndsWith(() => {
          someoneElse();
          if (what === 'a publish changed since') return problem(409, 'VERSION_CONFLICT');
          readStatus = 500;
          return lost();
        });
      await open();
      await typeAndStore();
      if (what === 'a save') await saveDraft();
      else if (what === 'a delete') await deleteIt();
      else await publish();
      const dialog = await screen.findByRole('alertdialog', { name: /./ });
      if (what === 'a save' || what === 'a delete')
        expect(dialog.textContent).toContain(t('editor.conflict.reloadNote'));
      readStatus = 0;
      await user().click(within(dialog).getByRole('button', { name: t('editor.conflict.reload') }));
      await waitFor(() => expect(nameField().value).toBe('Cizí'));
      await user().click(await screen.findByRole('button', { name: t('editor.localDraft.restore') }));
      await waitFor(() => expect(nameField().value).toBe('Stehenní kost moje'));
    },
  );

  it('B1: when the text cannot be stored, the conflict dialog says it will be lost', async () => {
    const put = vi.spyOn(drafts.store!, 'put').mockRejectedValue(new Error('quota'));
    writesConflict();
    await open();
    await user().type(nameField(), ' moje');
    await areasRead();
    await saveDraft();
    const dialog = await conflictDialog();
    expect(dialog.textContent).toContain(t('editor.conflict.lostNote'));
    expect(dialog.textContent).not.toContain(t('editor.conflict.reloadNote'));
    put.mockRestore();
  });

  it('m6: deleting an unchanged chapter that someone else saved says nothing about unsaved changes', async () => {
    writesConflict();
    await open();
    await deleteIt();
    const dialog = await conflictDialog();
    expect(dialog.textContent).not.toContain(t('editor.conflict.lostNote'));
    expect(dialog.textContent).not.toContain(t('editor.conflict.reloadNote'));
  });

  /** A publish whose result cannot be learnt, after which the author stays and the connection comes back. */
  async function stayAfterUnknown(after: Record<string, unknown>) {
    publishEndsWith(() => {
      readStatus = 500;
      return lost();
    }, after);
    await open();
    await user().type(nameField(), ' moje');
    await publish();
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.publishUnknown.title') });
    await user().click(within(dialog).getByRole('button', { name: t('editor.conflict.back') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    readStatus = 0;
    // The server's version check.
    const writes: { method: string; version: number }[] = [];
    fetchSpy.mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'https://app');
      const method = init?.method ?? 'GET';
      if (url.pathname !== '/api/chapters/c1' || (method !== 'PUT' && method !== 'DELETE')) return usual(input, init);
      const version =
        method === 'PUT'
          ? (JSON.parse(String(init!.body)) as { version: number }).version
          : Number(url.searchParams.get('version'));
      writes.push({ method, version });
      if (version !== stored!['version']) return problem(409, 'VERSION_CONFLICT');
      return method === 'PUT' ? json({ ...stored, version: version + 1 }) : json(null, 204);
    });
    return writes;
  }

  it.each(['save', 'delete'])(
    'M2: unknown, then staying on an unchanged draft: the next %s goes through',
    async (action) => {
      const writes = await stayAfterUnknown({ version: 4 });
      if (action === 'save') await saveDraft();
      else await deleteIt();
      if (action === 'delete') await waitFor(() => expect(currentLocation()).toBe('/chapters'));
      await waitFor(() => expect(writes).toEqual([{ method: action === 'save' ? 'PUT' : 'DELETE', version: 4 }]));
    },
  );

  it.each([
    { what: 'the publish happened', after: { version: 5, state: 'published' }, action: 'save' },
    { what: 'the publish happened', after: { version: 5, state: 'published' }, action: 'delete' },
    { what: 'someone else saved', after: { version: 9 }, action: 'save' },
  ])(
    'unknown, then staying, where $what: the next $action writes nothing and offers the current version',
    async ({ after, action }) => {
      const writes = await stayAfterUnknown(after);
      await user().type(nameField(), ' dál');
      if (action === 'save') await saveDraft();
      else await deleteIt();
      const dialog = await conflictDialog();
      expect(dialog.textContent).toContain(t('editor.conflict.movedText'));
      expect(dialog.textContent).toContain(t('editor.conflict.reloadNote'));
      expect(writes).toEqual([]);
      await user().click(within(dialog).getByRole('button', { name: t('editor.conflict.reload') }));
      await waitFor(() => expect(nameField().value).toBe('Stehenní kost'));
      if (after.state === 'published')
        expect(screen.queryByRole('button', { name: t('editor.actions.saveDraft') })).toBeNull();
      await user().click(await screen.findByRole('button', { name: t('editor.localDraft.restore') }));
      await waitFor(() => expect(nameField().value).toBe('Stehenní kost moje dál'));
      expect(writes).toEqual([]);
    },
  );

  it('m3: unknown, then staying: when the read before the next save fails, nothing was saved, also after leaving', async () => {
    const writes = await stayAfterUnknown({ version: 4 });
    readStatus = 500;
    await saveDraft();
    expect(await screen.findByText(t('editor.saveFailed'))).toBeTruthy();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fetchSpy.mockImplementation(async (input, init) => {
      if (new URL(String(input), 'https://app').pathname === '/api/chapters/c1') {
        await gate;
        return lost();
      }
      return usual(input, init);
    });
    vi.mocked(showToast).mockClear();
    await saveDraft();
    await act(async () => void (await goTo('/chapters/new')));
    await act(async () => release());
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ title: t('editor.left.notSaved') })),
    );
    expect(writes).toEqual([]);
  });

  it.each(['changed', 'unknown'])(
    'M3: a later publish that ends as %s takes the notice of the refused one away',
    async (outcome) => {
      publishEndsWith(refused);
      await open();
      await publish();
      await screen.findByText(t('editor.publishFailed.title'));
      publishEndsWith(() => {
        if (outcome === 'changed') return problem(409, 'VERSION_CONFLICT');
        readStatus = 500;
        return lost();
      });
      await publish();
      const dialog = await screen.findByRole('alertdialog', { name: /./ });
      await user().click(within(dialog).getByRole('button', { name: t('editor.conflict.back') }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(failedTitle()).toBeNull();
    },
  );

  describe('M1: the chosen readers survive a publish that did not end well', () => {
    // The pickers' dialogs need frames that take a real turn, as in the #248 tests.
    beforeEach(() => {
      vi.stubGlobal(
        'requestAnimationFrame',
        (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number,
      );
      vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
    });
    afterEach(() => {
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 0));
    });
    const ta = (key: string, options: Record<string, unknown> = {}) => i18n.t(`access:${key}`, options);
    async function publishForGroup() {
      const u = user();
      await areasRead();
      await u.click(screen.getByRole('button', { name: t('editor.actions.publish') }));
      const dialog = await screen.findByRole('dialog', { name: t('editor.publishDialog.titlePlain') });
      await u.click(await within(dialog).findByRole('button', { name: new RegExp(ta('publish.audience')) }));
      await u.click(await screen.findByRole('option', { name: ta('publish.audiences.selected') }));
      await u.click(within(dialog).getByRole('button', { name: ta('publish.addGroup') }));
      const picker = await screen.findByRole('dialog', { name: ta('groupPicker.title') });
      await u.click(await within(picker).findByRole('button', { name: /1\. ročník/ }));
      await u.click(within(picker).getByRole('button', { name: ta('picker.pick') }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: ta('groupPicker.title') })).toBeNull());
      await u.click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirmPlain') }));
    }
    async function theGroupIsStillChosen() {
      await areasRead();
      await user().click(screen.getByRole('button', { name: t('editor.actions.publish') }));
      const dialog = await screen.findByRole('dialog', { name: t('editor.publishDialog.titlePlain') });
      const chosen = await within(dialog).findByRole('list', { name: ta('publish.chosen') });
      expect(within(chosen).getByText(ta('target.group', { name: '1. ročník' }))).toBeTruthy();
    }

    it.each(['a save refused for a conflict', 'a publish changed since', 'a publish of unknown result'])(
      'a stored chapter: %s',
      async (what) => {
        if (what === 'a save refused for a conflict') writesConflict();
        else
          publishEndsWith(() => {
            if (what === 'a publish changed since') someoneElse();
            else readStatus = 500;
            return what === 'a publish changed since' ? problem(409, 'VERSION_CONFLICT') : lost();
          });
        await open();
        await publishForGroup();
        const dialog = await screen.findByRole('alertdialog', { name: /./ });
        readStatus = 0;
        if (what === 'a publish of unknown result') someoneElse();
        await user().click(within(dialog).getByRole('button', { name: t('editor.conflict.reload') }));
        await waitFor(() => expect(nameField().value).toBe('Cizí'));
        fetchSpy.mockImplementation(usual);
        await theGroupIsStillChosen();
      },
    );

    it('a new chapter changed before its publish', async () => {
      publishStatus = 409;
      publishCode = 'VERSION_CONFLICT';
      await openNew();
      await user().type(nameField(), 'Nová');
      await pickModel(t('editor.models.main'), 'Stehenní kost');
      await type({ blocks: [p('p1', 'Text.')] });
      await publishForGroup();
      await user().click(within(await conflictDialog()).getByRole('button', { name: t('editor.conflict.reload') }));
      await waitFor(() => expect(currentLocation()).toBe('/chapters/new1/edit'));
      await theGroupIsStillChosen();
    });
  });
});

describe('a delete or restore that fails after the author left the editor (#616)', () => {
  const fake = fetchSpy.getMockImplementation()!;
  afterEach(() => void fetchSpy.mockImplementation(fake));

  /** Holds the request `method path`; the returned call lets it end with `reply`. */
  function hold(method: string, path: string, reply: () => Response) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fetchSpy.mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'https://app');
      if ((init?.method ?? 'GET') !== method || url.pathname !== path) return fake(input, init);
      calls.push({ method, url, body: undefined, headers: new Headers() });
      await gate;
      return reply();
    });
    return async () => {
      await act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    };
  }
  const leave = async () => {
    await act(async () => void (await goTo('/chapters/new')));
    await screen.findByRole('heading', { level: 1, name: t('editor.title.create') });
    vi.mocked(showToast).mockClear();
  };
  const actions = {
    delete: {
      method: 'DELETE',
      path: '/api/chapters/c1',
      run: async () => {
        await user().click(screen.getByRole('button', { name: t('editor.actions.delete') }));
        const dialog = await screen.findByRole('alertdialog', { name: /^Smazat kapitolu „.+“\?$/ });
        await user().click(within(dialog).getByRole('button', { name: t('editor.deleteDialog.confirm') }));
      },
      refused: 'editor.left.notDeleted',
      unanswered: 'editor.left.deleteUnknown',
    },
    restore: {
      method: 'POST',
      path: '/api/chapters/c1/versions/2/restore',
      run: async () => {
        const dialog = await openHistory();
        await askRestore(dialog);
        await user().click(within(dialog).getByRole('button', { name: t('editor.history.confirm') }));
      },
      refused: 'editor.left.notRestored',
      unanswered: 'editor.left.restoreUnknown',
    },
  } as const;
  const lost = (): Response => {
    throw new TypeError('Failed to fetch');
  };

  it('a restore failing after only its page was left says so: the author believes it was restored', async () => {
    const answer = hold(actions.restore.method, actions.restore.path, () => problem(503, 'X'));
    await openStored();
    await actions.restore.run();
    await waitFor(() => expect(sent(actions.restore.method, actions.restore.path)).toHaveLength(1));
    await user().click(screen.getByRole('button', { name: t('editor.actions.backToEdit') }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: t('editor.history.title') })).toBeNull());
    vi.mocked(showToast).mockClear();
    await answer();
    expect(vi.mocked(showToast).mock.calls).toStrictEqual([
      [{ tone: 'warning', title: t('editor.left.restoreUnknown'), description: 'Stehenní kost' }],
    ]);
  });

  it('a delete answered 404 does not claim that the chapter is still there', async () => {
    const answer = hold(actions.delete.method, actions.delete.path, () => problem(404, 'NOT_FOUND'));
    await openStored();
    await actions.delete.run();
    await waitFor(() => expect(sent(actions.delete.method, actions.delete.path)).toHaveLength(1));
    await leave();
    await answer();
    expect(vi.mocked(showToast).mock.calls).toStrictEqual([
      [{ tone: 'warning', title: i18n.t('errors:NOT_FOUND'), description: 'Stehenní kost' }],
    ]);
  });

  it.each([
    { what: 'without an answer', reply: lost },
    { what: 'met by an outage', reply: () => problem(503, 'X') },
  ])('#638: a delete $what, the editor open: nothing about saving, the result is not known', async ({ reply }) => {
    const answer = hold(actions.delete.method, actions.delete.path, reply);
    await openStored();
    await actions.delete.run();
    await waitFor(() => expect(sent(actions.delete.method, actions.delete.path)).toHaveLength(1));
    await answer();
    expect(await screen.findByText(t('editor.left.deleteUnknown'))).toBeTruthy();
    expect(screen.getByText(t('editor.deleteUnknown.text'))).toBeTruthy();
    expect(screen.queryByText(t('editor.saveFailed'))).toBeNull();
  });

  it.each([
    { what: 'refused', reply: () => problem(403, 'NOT_PERMITTED'), said: 'editor.deleteFailed' },
    { what: 'without an answer', reply: lost, said: 'editor.left.deleteUnknown' },
  ])(
    '#638: a delete $what is seen under the notice of an earlier refused save, which stays',
    async ({ reply, said }) => {
      const answer = hold(actions.delete.method, actions.delete.path, reply);
      await openStored();
      await user().clear(screen.getByRole('textbox', { name: new RegExp(`^${t('editor.basics.name')}`) }));
      await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
      expect(await screen.findByText(t('editor.blocked.title'))).toBeTruthy();
      await actions.delete.run();
      await waitFor(() => expect(sent(actions.delete.method, actions.delete.path)).toHaveLength(1));
      await answer();
      expect(await screen.findByText(t(said))).toBeTruthy();
      expect(screen.getByText(t('editor.blocked.title'))).toBeTruthy();
    },
  );

  it('#638: a failed delete after what refused the save was fixed: no "blocked" notice any more', async () => {
    const answer = hold(actions.delete.method, actions.delete.path, () => problem(403, 'NOT_PERMITTED'));
    await openStored();
    const name = screen.getByRole('textbox', { name: new RegExp(`^${t('editor.basics.name')}`) });
    await user().clear(name);
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    expect(await screen.findByText(t('editor.blocked.title'))).toBeTruthy();
    await user().type(name, 'Stehenní kost');
    await actions.delete.run();
    await waitFor(() => expect(sent(actions.delete.method, actions.delete.path)).toHaveLength(1));
    await answer();
    expect(await screen.findByText(t('editor.deleteFailed'))).toBeTruthy();
    expect(screen.queryByText(t('editor.blocked.title'))).toBeNull();
  });

  it('#638: a refused delete names the deletion', async () => {
    const answer = hold(actions.delete.method, actions.delete.path, () => problem(403, 'NOT_PERMITTED'));
    await openStored();
    await actions.delete.run();
    await waitFor(() => expect(sent(actions.delete.method, actions.delete.path)).toHaveLength(1));
    await answer();
    expect(await screen.findByText(t('editor.deleteFailed'))).toBeTruthy();
    expect(screen.queryByText(t('editor.saveFailed'))).toBeNull();
  });

  it.each([
    { what: 'refused', reply: () => problem(403, 'NOT_PERMITTED'), said: 'editor.deleteFailed' },
    { what: 'without an answer', reply: lost, said: 'editor.left.deleteUnknown' },
  ])('#875: a delete $what is said by its button, not in the save bar, and the page shows it', async (step) => {
    const shown: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      shown.push(this);
    };
    onTestFinished(() => void delete (Element.prototype as Partial<Element>).scrollIntoView);
    const answer = hold(actions.delete.method, actions.delete.path, step.reply);
    await openStored();
    await actions.delete.run();
    await waitFor(() => expect(sent(actions.delete.method, actions.delete.path)).toHaveLength(1));
    await answer();
    const title = await screen.findByText(t(step.said));
    const alerts = screen.getAllByRole('alert').filter((node) => node.contains(title));
    expect(alerts).toHaveLength(1);
    expect(title.closest('[data-mish-save-bar]')).toBeNull();
    await waitFor(() => expect(shown.some((node) => node.contains(title))).toBe(true));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: t('editor.actions.delete') })),
    );
  });

  it('#875: a delete that fails while the author writes in a field leaves the page where it is (#638)', async () => {
    const shown = vi.fn();
    Element.prototype.scrollIntoView = shown;
    onTestFinished(() => void delete (Element.prototype as Partial<Element>).scrollIntoView);
    const answer = hold(actions.delete.method, actions.delete.path, () => problem(403, 'NOT_PERMITTED'));
    await openStored();
    await actions.delete.run();
    await waitFor(() => expect(sent(actions.delete.method, actions.delete.path)).toHaveLength(1));
    await user().keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    const name = screen.getByRole('textbox', { name: new RegExp(`^${t('editor.basics.name')}`) });
    name.focus();
    shown.mockClear();
    await answer();
    expect(await screen.findByText(t('editor.deleteFailed'))).toBeTruthy();
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 100))));
    expect(shown).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(name);
  });

  it('#638: a restore without an answer, the history open: the result is not known', async () => {
    const answer = hold(actions.restore.method, actions.restore.path, lost);
    await openStored();
    await actions.restore.run();
    await waitFor(() => expect(sent(actions.restore.method, actions.restore.path)).toHaveLength(1));
    await answer();
    expect(await screen.findByText(t('editor.history.unknown'))).toBeTruthy();
    expect(screen.queryByText(/Verzi se nepodařilo obnovit/)).toBeNull();
  });

  describe.each(['delete', 'restore'] as const)('%s', (name) => {
    const action = actions[name];
    it.each([
      { what: 'refused', reply: () => problem(409, 'VERSION_CONFLICT'), says: action.refused },
      { what: 'without an answer', reply: lost, says: action.unanswered },
      { what: 'met by an outage', reply: () => problem(503, 'X'), says: action.unanswered },
    ])('$what: a warning names the chapter', async ({ reply, says }) => {
      const answer = hold(action.method, action.path, reply);
      await openStored();
      await action.run();
      await waitFor(() => expect(sent(action.method, action.path)).toHaveLength(1));
      await leave();
      await answer();
      expect(vi.mocked(showToast).mock.calls).toStrictEqual([
        [{ tone: 'warning', title: t(says), description: 'Stehenní kost' }],
      ]);
      expect(currentLocation()).toBe('/chapters/new');
    });

    it('answered with the session over: no message for whoever comes next', async () => {
      const answer = hold(action.method, action.path, () => problem(401, 'UNAUTHENTICATED'));
      await openStored();
      await action.run();
      await waitFor(() => expect(sent(action.method, action.path)).toHaveLength(1));
      await leave();
      await answer();
      expect(showToast).not.toHaveBeenCalled();
    });
  });
});

describe('text typed while a save runs, and a save without an answer (#590, #583, #631)', () => {
  const usual = fetchSpy.getMockImplementation()!;
  let gate: Promise<void> | undefined;
  let lose: 'stored' | 'not stored' | 'changed' | 'failed' | undefined;
  let publish: (() => Response) | undefined;

  /** A server that stores what it is sent, one version on; a gate holds its answer, `lose` drops it. */
  beforeEach(() => {
    gate = lose = publish = undefined;
    window.history.replaceState(null, '', '/');
    vi.mocked(showToast).mockClear();
    fetchSpy.mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'https://app');
      const method = init?.method ?? 'GET';
      if (url.pathname.endsWith('/publish') && publish) {
        calls.push({ method, url, body: JSON.parse(String(init?.body)), headers: new Headers() });
        return publish();
      }
      const create = method === 'POST' && url.pathname === '/api/chapters';
      if (!create && method !== 'PUT') return usual(input, init);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      calls.push({ method, url, body, headers: new Headers() });
      const lost = lose;
      lose = undefined;
      if (!create && body['version'] !== stored!['version']) return problem(409, 'VERSION_CONFLICT');
      await gate;
      if (lost === 'failed') return problem(500, 'INTERNAL_ERROR');
      if (lost !== 'not stored') {
        const version = create ? 1 : (body['version'] as number) + 1;
        const base = stored ?? { id: 'new1', state: 'draft', ownerId: 'alice-sub' };
        stored = { ...base, ...body, version, ...(lost === 'changed' ? { name: 'Cizí' } : {}) };
      }
      if (lost) throw new TypeError('Failed to fetch');
      return json(stored, create ? 201 : 200);
    });
  });
  afterEach(() => void fetchSpy.mockImplementation(usual));

  const nameField = () => screen.getByRole<HTMLInputElement>('textbox', { name: new RegExp(t('editor.basics.name')) });
  const button = (key: string) => screen.getByRole('button', { name: t(key) });
  const press = (key: string) => user().click(button(key));
  const puts = (id = 'c1') => sent('PUT', `/api/chapters/${id}`).map((c) => c.body as Record<string, unknown>);
  const toasts = () => vi.mocked(showToast).mock.calls.map(([toast]) => toast.title);
  const plain = { subchapterModels: [], modelIds: ['femur'], content: { blocks: [p('p1', 'Text.')] } };
  const open = async () => {
    await openStored(plain);
    await areasRead();
  };
  it.each([
    ['a stored chapter', 'alice-sub:chapter:c1~@other'],
    ['a stored chapter, copied by the earlier version', 'alice-sub:chapter:c1'],
    ['a new chapter', 'alice-sub:chapter:new~@other'],
  ])('#1080: a save of %s keeps the copy another window holds', async (what, at) => {
    if (what === 'a new chapter') {
      await openNew();
      await user().type(nameField(), 'Nová');
      await type({ blocks: [p('p1', 'Text.')] });
      await pickModel(t('editor.models.main'), 'Stehenní kost');
      await areasRead();
    } else {
      await open();
      await user().type(nameField(), ' dál');
    }
    const other = { baseVersion: what === 'a new chapter' ? null : 3, savedAt: Date.now(), body: { name: 'Druhé' } };
    await drafts.store!.put(at, other);
    await press('editor.actions.saveDraft');
    await waitFor(() => expect(toasts()).toHaveLength(1));
    // Where it is: under its own address, or already set aside to be offered by an editor opened on the saved item.
    await waitFor(() =>
      expect([...drafts.store!.data.values()]).toEqual([expect.objectContaining({ body: other.body, kept: true })]),
    );
  });

  const hold = () => {
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    return () =>
      act(async () => {
        gate = undefined;
        release();
      });
  };
  async function confirmPublish() {
    await press('editor.actions.publish');
    const dialog = await screen.findByRole('dialog', { name: t('editor.publishDialog.titlePlain') });
    await within(dialog).findByText(i18n.t('access:publish.quizzes'));
    await user().click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirmPlain') }));
  }
  const newText = { blocks: [p('p1', 'Text. A dál.')] };

  it.each(['name', 'content'])('typed %s during a save: it stays, the next save goes over version 4', async (what) => {
    await open();
    await user().type(nameField(), ' jedna');
    const answer = hold();
    await press('editor.actions.saveDraft');
    await waitFor(() => expect(puts()).toHaveLength(1));
    if (what === 'name') await user().type(nameField(), ' dvě');
    else await type(newText);
    const editorProps = editor.props!.initial;
    await answer();
    await waitFor(() => expect(toasts()).toEqual([t('editor.toast.savedEarlier')]));
    expect(currentLocation()).toBe('/chapters/c1/edit');
    // The rich-text editor was not started again.
    expect(editor.props!.initial).toBe(editorProps);
    expect(screen.getByText(`· ${t('editor.status.dirty')}`)).toBeTruthy();
    const earlier = vi.mocked(showToast).mock.calls.at(-1)![0].id;
    expect(earlier).toBeTruthy();
    vi.mocked(closeToast).mockClear();
    await press('editor.actions.saveDraft');
    expect(closeToast).toHaveBeenCalledWith(earlier);
    await waitFor(() => expect(toasts().at(-1)).toBe(t('editor.toast.saved')));
    expect(puts()[1]).toMatchObject(
      what === 'name'
        ? { name: 'Stehenní kost jedna dvě', version: 4 }
        : { name: 'Stehenní kost jedna', version: 4, content: newText },
    );
  });

  it('typed during a publish: the chapter is published and the text stays', async () => {
    publish = () => json({ chapter: stored, warnings: [] });
    await open();
    const answer = hold();
    await confirmPublish();
    await waitFor(() => expect(puts()).toHaveLength(1));
    await user().type(nameField(), ' dál');
    await answer();
    await waitFor(() => expect(toasts()).toEqual([t('editor.toast.publishedEarlier')]));
    expect(nameField().value).toBe('Stehenní kost dál');
    expect(button('editor.actions.savePublished')).toBeTruthy();
    stored = { ...stored, state: 'published', version: 5 };
    await press('editor.actions.savePublished');
    await waitFor(() => expect(puts()[1]).toMatchObject({ name: 'Stehenní kost dál', version: 5 }));
  });

  /** #1050: only the own publishing changed the chapter, unless someone else did afterwards. */
  it.each([
    ['only published by this save', 5, false],
    ['changed by someone else as well', 6, true],
  ])('published, typed on and left, %s: the draft says so truly', async (_, version, outdated) => {
    publish = () => json({ chapter: stored, warnings: [] });
    await open();
    const answer = hold();
    await confirmPublish();
    await waitFor(() => expect(puts()).toHaveLength(1));
    await user().type(nameField(), ' dál');
    await act(async () => void (await goTo('/chapters/new')));
    await screen.findByRole('heading', { level: 1, name: t('editor.title.create') });
    await answer();
    await waitFor(() => expect(toasts()).toHaveLength(1));
    stored = { ...stored, state: 'published', version };
    await act(async () => void (await goTo('/chapters/c1/edit')));
    await screen.findByRole('button', { name: t('editor.localDraft.restore') });
    expect(screen.queryByText(t('editor.localDraft.outdated')) !== null).toBe(outdated);
    expect(await drafts.store!.entries()).toHaveLength(1);
  });

  async function createAndType(start: () => Promise<void>) {
    await openNew();
    await user().type(nameField(), 'Nová');
    await type({ blocks: [p('p1', 'Text.')] });
    await pickModel(t('editor.models.main'), 'Stehenní kost');
    await areasRead();
    const answer = hold();
    await start();
    await waitFor(() => expect(sent('POST', '/api/chapters')).toHaveLength(1));
    await user().type(nameField(), ' dál');
    await answer();
  }

  it('typed during the create of a new chapter: the address is its edit page, the text stays', async () => {
    await createAndType(() => press('editor.actions.saveDraft'));
    await waitFor(() => expect(toasts()).toEqual([t('editor.toast.savedEarlier')]));
    await waitFor(() => expect(currentLocation()).toBe('/chapters/new1/edit'));
    await waitFor(() => expect(items().includes('alice-sub:chapter:new1')).toBe(true));
    expect(items().includes('alice-sub:chapter:new')).toBe(false);
    await press('editor.actions.saveDraft');
    await waitFor(() => expect(puts('new1')[0]).toMatchObject({ name: 'Nová dál', version: 1 }));
  });

  // Under `act` the transition of the new address can stay until its lane expires (5 s): no scheduler frame is open.
  it.each([
    { what: 'refused', reply: () => problem(422, 'MODEL_NOT_PUBLISHED'), notice: 'editor.publishFailed.title' },
    { what: 'met by a change', reply: () => problem(409, 'VERSION_CONFLICT'), notice: 'editor.publishConflict.text' },
  ])(
    'typed during a create whose publish is $what: the text stays',
    async ({ reply, notice }) => {
      publish = reply;
      await createAndType(confirmPublish);
      expect(await screen.findByText(t(notice, { who: 'other' }))).toBeTruthy();
      if (notice === 'editor.publishConflict.text') await press('editor.conflict.back');
      expect(nameField().value).toBe('Nová dál');
      await waitFor(() => expect(currentLocation()).toBe('/chapters/new1/edit'), { timeout: 8_000 });
      await press('editor.actions.saveDraft');
      await waitFor(() => expect(puts('new1')[0]).toMatchObject({ name: 'Nová dál', version: 1 }));
    },
    15_000,
  );

  async function loseSave(how: typeof lose) {
    await open();
    await user().type(nameField(), ' moje');
    lose = how;
    await press('editor.actions.saveDraft');
  }

  it('a save without an answer that was stored is done', async () => {
    await loseSave('stored');
    await waitFor(() => expect(toasts()).toEqual([t('editor.toast.saved')]));
  });

  it('a save without an answer that was not stored says so', async () => {
    await loseSave('not stored');
    expect(await screen.findByText(t('editor.notSaved.text'))).toBeTruthy();
    await press('editor.actions.saveDraft');
    await waitFor(() => expect(toasts()).toEqual([t('editor.toast.saved')]));
    expect(puts().map((body) => body['version'])).toEqual([3, 3]);
  });

  it('a 500 on saving says the fault is ours and that it is not known whether it was saved (#723)', async () => {
    await loseSave('failed');
    expect(await screen.findByText(i18n.t('common:saveServerFault'))).toBeTruthy();
    expect(screen.queryByText(t('editor.notSaved.text'))).toBeNull();
  });

  it('a save without an answer over which the chapter holds something else is a conflict', async () => {
    await loseSave('changed');
    expect(await screen.findByRole('alertdialog', { name: t('editor.conflict.title') })).toBeTruthy();
  });

  it('not known: the next save reads first and goes over the version that was stored', async () => {
    await open();
    await user().type(nameField(), ' moje');
    lose = 'stored';
    readStatus = 500;
    await press('editor.actions.saveDraft');
    expect(await screen.findByText(t('editor.saveUnknown.text'))).toBeTruthy();
    expect(screen.getByText(t('editor.left.saveUnknown'))).toBeTruthy();
    readStatus = 0;
    await press('editor.actions.saveDraft');
    await waitFor(() => expect(toasts()).toEqual([t('editor.toast.saved')]));
    expect(puts()[1]).toMatchObject({ version: 4 });
  });

  it.each([
    { what: 'not stored', how: 'not stored' as const, read: 0 },
    { what: 'with an unknown result', how: 'stored' as const, read: 500 },
  ])('#638: after a save $what the focus is back on the pressed button', async ({ how, read }) => {
    await open();
    await user().type(nameField(), ' moje');
    lose = how;
    readStatus = read;
    const answer = hold();
    await press('editor.actions.saveDraft');
    await waitFor(() => expect(puts()).toHaveLength(1));
    // A browser moves the focus of a disabled button to <body>; jsdom does not.
    (document.activeElement as HTMLElement).blur();
    await answer();
    await waitFor(() => expect(document.activeElement).toBe(button('editor.actions.saveDraft')));
  });

  it('#631: a local text equal to the loaded chapter is deleted, whatever the order of its keys', async () => {
    await drafts.store!.put('alice-sub:chapter:c1', {
      baseVersion: 2,
      savedAt: Date.now() + 1000,
      kept: true,
      body: {
        content: { blocks: [{ data: { text: 'Text.' }, type: 'paragraph', id: 'p1' }] },
        subModels: {},
        mainModelId: 'femur',
        description: '',
        name: 'Stehenní kost',
      },
    });
    await open();
    await waitFor(() => expect(drafts.store!.data.size).toBe(0));
  });

  it.each(['Escape', 'editor.conflict.back', 'editor.conflict.close'])(
    '#631: the conflict dialog closed with %s gives the focus back to the button',
    async (how) => {
      await open();
      stored = { ...stored, version: 9 };
      await press('editor.actions.saveDraft');
      const dialog = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
      if (how === 'Escape') await user().keyboard('{Escape}');
      else await user().click(within(dialog).getByRole('button', { name: t(how) }));
      await waitFor(() => expect(document.activeElement).toBe(button('editor.actions.saveDraft')));
    },
  );

  it('#631: the dialog about an unknown result closed with Escape gives the focus back to the button', async () => {
    publish = () => {
      readStatus = 500;
      throw new TypeError('Failed to fetch');
    };
    await open();
    await confirmPublish();
    await screen.findByRole('alertdialog', { name: t('editor.publishUnknown.title') });
    await user().keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement?.getAttribute('data-opens')).toBe('main'));
  });

  it('#631: a failed "Načíst aktuální verzi" says so and offers a retry, which loads it', async () => {
    await open();
    await user().type(nameField(), ' moje');
    stored = { ...stored, version: 9, name: 'Cizí' };
    await press('editor.actions.saveDraft');
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
    readStatus = 500;
    await user().click(within(dialog).getByRole('button', { name: t('editor.conflict.reload') }));
    const notice = await screen.findByText(t('editor.reloadFailed.title'));
    await waitFor(() => expect(document.activeElement?.contains(notice)).toBe(true));
    expect(document.activeElement).not.toBe(document.body);
    expect(nameField().value).toBe('Stehenní kost moje');
    readStatus = 0;
    await user().click(screen.getByRole('button', { name: i18n.t('chapters:common.retry') }));
    const loaded = await screen.findByText(t('editor.reloaded.title'));
    await waitFor(() => expect(document.activeElement?.contains(loaded)).toBe(true));
    expect(nameField().value).toBe('Cizí');
  });
});

describe('a new chapter under the shell’s router', () => {
  const usual = fetchSpy.getMockImplementation()!;
  let gate: Promise<void> | undefined;
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    fetchSpy.mockImplementation(async (input, init) => {
      const answer = await usual(input, init);
      if (init?.method === 'POST' && new URL(String(input), 'https://app').pathname === '/api/chapters') await gate;
      return answer;
    });
  });
  afterEach(() => void fetchSpy.mockImplementation(usual));

  const nameField = () => screen.getByRole<HTMLInputElement>('textbox', { name: new RegExp(t('editor.basics.name')) });
  const to = (path: string) => act(async () => void (await goTo(path)));
  const back = (steps: number) =>
    act(async () => {
      await goTo(steps);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  async function openCreate() {
    render(browserRemote(i18n, '/chapters/new'));
    await screen.findByRole('heading', { level: 1, name: t('editor.title.create') });
    await waitFor(() => expect(editor.props).toBeDefined());
  }
  async function createAndStay() {
    await openCreate();
    await user().type(nameField(), 'Nová');
    await type({ blocks: [p('p1', 'Text.')] });
    await pickModel(t('editor.models.main'), 'Stehenní kost');
    await areasRead();
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await waitFor(() => expect(sent('POST', '/api/chapters')).toHaveLength(1));
    const input = nameField();
    await user().type(input, ' dál');
    await act(async () => {
      gate = undefined;
      release();
    });
    await waitFor(() => expect(currentLocation()).toBe('/chapters/new1/edit'));
    // The shell leaves the focus and the scroll of the form that goes on alone.
    expect(window.history.state.usr).toMatchObject(SAME_PAGE_STATE);
    return input;
  }

  it('a fragment link before the first save keeps the form', async () => {
    await openCreate();
    const input = nameField();
    await user().type(input, 'Nová');
    await followFragment();
    expect(nameField()).toBe(input);
    expect(input.value).toBe('Nová');
  });

  it('a create that stayed is on its edit page with its actions, the same form; a fragment link keeps it', async () => {
    const input = await createAndStay();
    expect(nameField()).toBe(input);
    expect(screen.getByRole('button', { name: t('editor.actions.history') })).toBeTruthy();
    expect(screen.getByRole('button', { name: t('editor.actions.delete') })).toBeTruthy();
    expect(screen.getByRole('button', { name: t('import.open') })).toBeTruthy();
    await followFragment();
    expect(nameField()).toBe(input);
    expect(input.value).toBe('Nová dál');
  });

  it('after it: "new" is empty, back reads the chapter, forward is empty again, a reload reads it', async () => {
    await createAndStay();
    await to('/chapters/new');
    await waitFor(() => expect(nameField().value).toBe(''));
    await back(-1);
    await waitFor(() => expect(currentLocation()).toBe('/chapters/new1/edit'));
    await waitFor(() => expect(nameField().value).toBe('Nová'));
    await back(1);
    await waitFor(() => expect(nameField().value).toBe(''));
    cleanup();
    render(browserRemote(i18n, '/chapters/new1/edit'));
    await waitFor(() => expect(nameField().value).toBe('Nová'));
  });

  it('after it, another chapter’s edit page shows that chapter', async () => {
    await createAndStay();
    stored = { id: 'c1', name: 'Jiná', version: 3, state: 'draft', ownerId: 'alice-sub', content: { blocks: [] } };
    await to('/chapters/c1/edit');
    await waitFor(() => expect(nameField().value).toBe('Jiná'));
  });
});

describe('a chapter left while its save runs, and what is said after a save (#590)', () => {
  const usual = fetchSpy.getMockImplementation()!;
  let gate: Promise<void> | undefined;
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    vi.mocked(showToast).mockClear();
    fetchSpy.mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'https://app');
      const method = init?.method ?? 'GET';
      const create = method === 'POST' && url.pathname === '/api/chapters';
      if (url.pathname === '/api/chapters/new1' && method === 'GET' && stored) return json(stored);
      if (!create && method !== 'PUT') return usual(input, init);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      calls.push({ method, url, body, headers: new Headers() });
      await gate;
      const version = create ? 1 : (body['version'] as number) + 1;
      stored = { ...(stored ?? { id: 'new1', state: 'draft', ownerId: 'alice-sub' }), ...body, version };
      return json(stored, create ? 201 : 200);
    });
  });
  afterEach(async () => {
    fetchSpy.mockImplementation(usual);
    await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'Alice')).restore();
  });

  const nameField = () => screen.getByRole<HTMLInputElement>('textbox', { name: new RegExp(t('editor.basics.name')) });
  const press = (key: string) => user().click(screen.getByRole('button', { name: t(key) }));
  const to = (path: string) => act(async () => void (await goTo(path)));
  const toasts = () => vi.mocked(showToast).mock.calls.map(([toast]) => toast.title);
  const hold = () => {
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    return () =>
      act(async () => {
        gate = undefined;
        release();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
  };
  const open = async () => {
    await openStored({ subchapterModels: [], modelIds: ['femur'], content: { blocks: [p('p1', 'Text.')] } });
    await areasRead();
  };

  it('a new chapter: the typed text belongs to it, not to "new"', async () => {
    await openNew();
    await user().type(nameField(), 'Nová');
    await type({ blocks: [p('p1', 'Text.')] });
    await pickModel(t('editor.models.main'), 'Stehenní kost');
    await areasRead();
    const answer = hold();
    await press('editor.actions.saveDraft');
    await waitFor(() => expect(sent('POST', '/api/chapters')).toHaveLength(1));
    await user().type(nameField(), ' dál');
    await to('/chapters');
    await answer();
    await waitFor(() => expect(items()).toEqual(['alice-sub:chapter:new1']));
    expect(written('alice-sub:chapter:new1')).toMatchObject({
      baseVersion: 1,
      body: { name: 'Nová dál' },
    });
    await to('/chapters/new');
    await screen.findByRole('heading', { level: 1, name: t('editor.title.create') });
    expect(screen.queryByRole('button', { name: t('editor.localDraft.restore') })).toBeNull();
    await to('/chapters/new1/edit');
    await screen.findByRole('button', { name: t('editor.localDraft.restore') });
  });

  it('typed during a publish: the message says it is published and the later changes are not saved', async () => {
    await open();
    const answer = hold();
    await press('editor.actions.publish');
    const dialog = await screen.findByRole('dialog', { name: t('editor.publishDialog.titlePlain') });
    await within(dialog).findByText(i18n.t('access:publish.quizzes'));
    await user().click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirmPlain') }));
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
    await user().type(nameField(), ' dál');
    await answer();
    await waitFor(() => expect(toasts()).toEqual([t('editor.toast.publishedEarlier')]));
  });

  it('text the rich-text editor has not reported yet counts as typed during the save', async () => {
    await open();
    await user().type(nameField(), ' jedna');
    const answer = hold();
    await press('editor.actions.saveDraft');
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
    // Its change is still waiting: only save() hands it over, as the real editor's does.
    const late = { blocks: [p('p1', 'Text. A dál.')] };
    editor.current = late;
    editor.pending = () => editor.props!.onChange(late);
    await answer();
    await waitFor(() => expect(toasts()).toEqual([t('editor.toast.savedEarlier')]));
    expect(currentLocation()).toBe('/chapters/c1/edit');
  });
});

describe('a chapter deleted between its save and its publish is said to be gone', () => {
  const usual = fetchSpy.getMockImplementation()!;
  afterEach(() => void fetchSpy.mockImplementation(usual));

  const nameField = () => screen.getByRole<HTMLInputElement>('textbox', { name: new RegExp(t('editor.basics.name')) });

  it.each([
    { what: 'a stored chapter', id: 'c1', typed: false },
    { what: 'a stored chapter, typed on meanwhile', id: 'c1', typed: true },
    { what: 'a new chapter', id: 'new1', typed: false },
    { what: 'a new chapter, typed on meanwhile', id: 'new1', typed: true },
  ])('$what: the page says it is not found', async ({ id, typed }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let gone = false;
    let asked = false;
    fetchSpy.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'https://app').pathname;
      if (path === `/api/chapters/${id}/publish`) {
        asked = true;
        await gate;
        gone = true;
        return problem(404, 'NOT_FOUND');
      }
      if (gone && path === `/api/chapters/${id}`) return problem(404, 'NOT_FOUND');
      return usual(input, init);
    });
    const u = user();
    if (id === 'c1') {
      await openStored({ subchapterModels: [], modelIds: ['femur'], content: { blocks: [p('p1', 'Text.')] } });
      await areasRead();
    } else {
      await openNew();
      await u.type(nameField(), 'Nová');
      await type({ blocks: [p('p1', 'Text.')] });
      await pickModel(t('editor.models.main'), 'Stehenní kost');
    }
    await u.click(screen.getByRole('button', { name: t('editor.actions.publish') }));
    const dialog = await screen.findByRole('dialog', { name: t('editor.publishDialog.titlePlain') });
    await u.click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirmPlain') }));
    await waitFor(() => expect(asked).toBe(true));
    if (typed) await u.type(nameField(), ' dál');
    await act(async () => release());

    expect(await screen.findByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') })).toBeTruthy();
    await waitFor(() => expect(currentLocation()).toBe(`/chapters/${id}/edit`));
    expect(drafts.store!.data.size).toBe(0);
  });

  it('#638: published, left while it runs and deleted before the publish: the message says it is gone', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let asked = false;
    vi.mocked(showToast).mockClear();
    fetchSpy.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'https://app').pathname;
      if (path !== '/api/chapters/c1/publish') return usual(input, init);
      asked = true;
      await gate;
      return problem(404, 'NOT_FOUND');
    });
    await openStored({ subchapterModels: [], modelIds: ['femur'], content: { blocks: [p('p1', 'Text.')] } });
    await areasRead();
    await user().click(screen.getByRole('button', { name: t('editor.actions.publish') }));
    const dialog = await screen.findByRole('dialog', { name: t('editor.publishDialog.titlePlain') });
    await user().click(within(dialog).getByRole('button', { name: t('editor.publishDialog.confirmPlain') }));
    await waitFor(() => expect(asked).toBe(true));
    await act(async () => void (await goTo('/chapters/new')));
    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(vi.mocked(showToast).mock.calls.map(([toast]) => toast.title)).toEqual([t('editor.left.gone')]);
  });
});

describe('the browser’s Back and Forward leaving the chapter editor (NAV-006)', () => {
  const nameField = () => screen.getByRole<HTMLInputElement>('textbox', { name: new RegExp(t('editor.basics.name')) });
  const leaveDialog = () => screen.findByRole('alertdialog', { name: t('editor.leave.title') });

  async function typed() {
    await openStored({}, testQueryClient(), async () => {
      render(browserRemote(i18n, '/chapters'));
      await act(async () => void (await goTo('/chapters/c1/edit')));
    });
    await user().type(nameField(), ' II');
  }

  it('Back asks; staying keeps the form, leaving goes back', async () => {
    await typed();
    await browserStep(-1);
    await user().click(within(await leaveDialog()).getByRole('button', { name: t('editor.leave.stay') }));
    expect(currentLocation()).toBe('/chapters/c1/edit');
    expect(window.location.pathname).toBe('/chapters/c1/edit');
    expect(nameField().value).toBe('Stehenní kost II');

    await browserStep(-1);
    await user().click(within(await leaveDialog()).getByRole('button', { name: t('editor.leave.leave') }));
    await waitFor(() => expect(currentLocation()).toBe('/chapters'));
    expect(window.location.pathname).toBe('/chapters');
  });

  it('Back from the page with the versions returns to the editor without a question; the next one asks', async () => {
    await typed();
    await openHistory();
    expect(window.location.pathname).toBe('/chapters/c1/edit/versions');
    await browserStep(-1);
    expect(window.location.pathname).toBe('/chapters/c1/edit');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await browserStep(1);
    expect(window.location.pathname).toBe('/chapters/c1/edit/versions');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await browserStep(-1);
    await browserStep(-1);
    expect(await leaveDialog()).toBeTruthy();
    expect(window.location.pathname).toBe('/chapters/c1/edit');
  });
});

describe('main area of a subchapter (#615, CH-050)', () => {
  const choch = { textureId: 'mask', areaId: 'a-choch' };
  const intro = (): ChapterContent => ({ blocks: [p('i1', 'Úvod.'), ...threeSubchapters().blocks] });
  const rowName = (number: number, title: string) => t('editor.models.row', { number, title });
  const value = () => t('editor.mainArea.value', { texture: 'Povrch', area: 'Velký chocholík' });

  async function chooseArea(row: string) {
    const u = user();
    await modelAction(row, t('editor.mainArea.choose'));
    const dialog = await screen.findByRole('dialog', { name: t('editor.mainArea.title', { row }) });
    // The model is the one the subchapter shows: only its textures and areas are offered.
    expect(within(dialog).queryByLabelText(t('editor.area.model'))).toBeNull();
    await u.selectOptions(within(dialog).getByLabelText(t('editor.area.texture')), 'mask');
    await u.selectOptions(within(dialog).getByLabelText(t('editor.area.area')), 'a-choch');
    await u.click(within(dialog).getByRole('button', { name: t('editor.mainArea.confirm') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  }
  const saveDraft = async () => {
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
    return sent('PUT', '/api/chapters/c1')[0]!.body as { mainAreas: unknown; subchapterModels: unknown };
  };

  it('#994: a model of the chapter without areas is said once, at the row of the chapter', async () => {
    await openStored({ mainModelId: 'tibia', subchapterModels: [], content: intro() });
    const said = await screen.findByText(t('editor.mainArea.noAreasMain'));
    expect(panelRow('main').contains(said)).toBe(true);
    expect(screen.queryByText(t('editor.mainArea.noAreas'))).toBeNull();
    expect(await rowActions(rowName(1, 'Hlavice'))).not.toContain(t('editor.mainArea.choose'));
  }, 30_000);

  it('is chosen for the introduction and a subchapter with the default model, and saved', async () => {
    await openStored({ content: intro() });
    await chooseArea(t('editor.models.intro'));
    await chooseArea(rowName(1, 'Hlavice'));
    expect(within(panelRow('s1')).getByText(value())).toBeTruthy();
    expect(within(panelRow('intro')).getByText(value())).toBeTruthy();
    // Tibia has no areas: said, not an empty list.
    expect(within(panelRow('s2')).getByText(t('editor.mainArea.noAreas'))).toBeTruthy();
    expect((await saveDraft()).mainAreas).toEqual([
      { headingBlockId: null, ...choch },
      { headingBlockId: 's1', ...choch },
    ]);
  }, 30_000);

  it('shows the stored one after opening, and can be removed', async () => {
    await openStored({ mainAreas: [{ headingBlockId: 's1', ...choch }] });
    await waitFor(() => expect(within(panelRow('s1')).getByText(value())).toBeTruthy());
    await modelAction(rowName(1, 'Hlavice'), t('editor.mainArea.remove'));
    expect((await saveDraft()).mainAreas).toEqual([]);
  });

  it('another model drops it, says which, and "Vrátit zpět" brings both back', async () => {
    await openStored({ mainAreas: [{ headingBlockId: 's1', ...choch }] });
    await waitFor(() => expect(within(panelRow('s1')).getByText(value())).toBeTruthy());
    const row = rowName(1, 'Hlavice');
    await pickModel(row, 'Holenní kost');
    expect(screen.getByText(t('editor.mainArea.droppedItem', { row, area: 'Velký chocholík' }))).toBeTruthy();
    expect(within(panelRow('s1')).queryByText(value())).toBeNull();
    await user().click(screen.getByRole('button', { name: t('editor.mainArea.undo') }));
    await waitFor(() => expect(within(panelRow('s1')).getByText(value())).toBeTruthy());
    expect(within(panelRow('s1')).getByText(t('editor.models.none'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('editor.mainArea.undo') })).toBeNull();
  }, 30_000);

  it('another default model drops the areas of the subchapters that show it, not of the others', async () => {
    await openStored({
      subchapterModels: [{ headingBlockId: 's2', modelId: 'femur' }],
      mainAreas: [
        { headingBlockId: 's1', ...choch },
        { headingBlockId: 's2', ...choch },
      ],
    });
    await waitFor(() => expect(within(panelRow('s1')).getByText(value())).toBeTruthy());
    await pickModel(t('editor.models.main'), 'Holenní kost');
    expect(within(panelRow('s1')).queryByText(value())).toBeNull();
    expect(within(panelRow('s2')).getByText(value())).toBeTruthy();
  }, 30_000);

  it('a deleted heading takes it along, the warning names it; the heading back brings it back', async () => {
    await openStored({ mainAreas: [{ headingBlockId: 's1', ...choch }] });
    await waitFor(() => expect(within(panelRow('s1')).getByText(value())).toBeTruthy());
    await type({ blocks: threeSubchapters().blocks.filter((b) => b.id !== 's1') });
    const warning = t('editor.findings.SUBCHAPTER_MAIN_AREA_ORPHANED', { title: 'Hlavice', area: 'Velký chocholík' });
    await openList();
    await waitFor(() => expect(screen.getAllByText(warning).length).toBeGreaterThanOrEqual(2));
    await type(threeSubchapters());
    await waitFor(() => expect(within(panelRow('s1')).getByText(value())).toBeTruthy());
    await type({ blocks: threeSubchapters().blocks.filter((b) => b.id !== 's1') });
    expect((await saveDraft()).mainAreas).toEqual([]);
  });

  it('a lost area is named at its row, blocks saving and another can be chosen', async () => {
    await openStored({ mainAreas: [{ headingBlockId: 's1', textureId: 'mask', areaId: 'a-gone' }] });
    const lost = t('editor.findings.MAIN_AREA_MISSING', { place: 'subchapter', title: 'Hlavice' });
    await openList();
    await waitFor(() => expect(screen.getAllByText(lost).length).toBeGreaterThan(0));
    expect(within(panelRow('s1')).getByText(t('editor.mainArea.lost'))).toBeTruthy();
    // The hint under "Kontrola" names it among what blocks saving.
    expect(screen.getByText(t('editor.check.hint')).textContent).toContain('hlavní oblast');
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    expect(await screen.findByText(t('editor.blocked.title'))).toBeTruthy();
    expect(sent('PUT', '/api/chapters/c1')).toHaveLength(0);
    // Kontrola goes to the row of the subchapter.
    await user().click(screen.getByRole('button', { name: t('editor.check.goTo') }));
    expect(document.activeElement).toBe(panelRow('s1'));
    const row = rowName(1, 'Hlavice');
    await modelAction(row, t('editor.mainArea.change'));
    const dialog = await screen.findByRole('dialog', { name: t('editor.mainArea.title', { row }) });
    await user().selectOptions(within(dialog).getByLabelText(t('editor.area.texture')), 'mask');
    await user().selectOptions(within(dialog).getByLabelText(t('editor.area.area')), 'a-choch');
    await user().click(within(dialog).getByRole('button', { name: t('editor.mainArea.confirm') }));
    expect((await saveDraft()).mainAreas).toEqual([{ headingBlockId: 's1', ...choch }]);
  }, 30_000);

  it('a save whose answer got lost is judged by what is stored, main areas included', async () => {
    const usual = fetchSpy.getMockImplementation()!;
    onTestFinished(() => void fetchSpy.mockImplementation(usual));
    fetchSpy.mockImplementation(async (input, init) => {
      const response = await usual(input, init);
      if (init?.method !== 'PUT') return response;
      stored = { ...stored, ...(JSON.parse(init.body as string) as object), version: 4 };
      throw new TypeError('Failed to fetch');
    });
    await openStored();
    await chooseArea(rowName(1, 'Hlavice'));
    await saveDraft();
    await waitFor(() => expect(screen.queryByText(`· ${t('editor.status.dirty')}`)).toBeNull());
  }, 30_000);

  it('a copy of a draft from the browser brings it back; one without the field keeps the stored ones', async () => {
    const body = {
      name: 'Rozepsaná',
      description: '',
      mainModelId: 'femur',
      subModels: {},
      content: threeSubchapters(),
    };
    const offer = async (draft: object) => {
      await drafts.store!.put('alice-sub:chapter:c1', { baseVersion: 3, savedAt: Date.now() + 1000, body: draft });
      await openStored({ mainAreas: [{ headingBlockId: 's3', ...choch }] });
      await user().click(await screen.findByRole('button', { name: t('editor.localDraft.restore') }));
      await waitFor(() => expect(screen.getByText(t('editor.restored.title'))).toBeTruthy());
    };
    await offer({ ...body, mainAreas: { s1: choch } });
    expect((await saveDraft()).mainAreas).toEqual([{ headingBlockId: 's1', ...choch }]);
    cleanup();
    calls = [];
    drafts.renew();
    await offer(body);
    expect((await saveDraft()).mainAreas).toEqual([{ headingBlockId: 's3', ...choch }]);
  }, 30_000);

  const notice = () => screen.queryByRole('button', { name: t('editor.mainArea.undo') });
  const item = (row: string) => t('editor.mainArea.droppedItem', { row, area: 'Velký chocholík' });
  const change = (row: string, model: string) => pickModel(row, model);
  const choose = (row: string, model: string) => pickModel(row, model);
  /** Areas on subchapters 1 and 3, all on the default model. */
  const two = async () => {
    await openStored({
      subchapterModels: [],
      mainAreas: [
        { headingBlockId: 's1', ...choch },
        { headingBlockId: 's3', ...choch },
      ],
    });
    await waitFor(() => expect(within(panelRow('s1')).getByText(value())).toBeTruthy());
  };
  const both = [
    { headingBlockId: 's1', ...choch },
    { headingBlockId: 's3', ...choch },
  ];
  const main = () => t('editor.models.main');

  it('come back by themselves when the model is shown again (a wrong pick corrected)', async () => {
    await two();
    await change(main(), 'Holenní kost');
    expect(screen.getByText(`${item(rowName(1, 'Hlavice'))} ${item(rowName(3, 'Distální konec'))}`)).toBeTruthy();
    await change(main(), 'Stehenní kost');
    expect(notice()).toBeNull();
    expect((await saveDraft()).mainAreas).toEqual(both);
  }, 30_000);

  it('stay listed and undoable after a change of another subchapter or an area chosen elsewhere', async () => {
    await openStored({ subchapterModels: [], mainAreas: [{ headingBlockId: 's1', ...choch }] });
    await waitFor(() => expect(within(panelRow('s1')).getByText(value())).toBeTruthy());
    await choose(rowName(1, 'Hlavice'), 'Holenní kost');
    await choose(rowName(3, 'Distální konec'), 'Holenní kost');
    await chooseArea(rowName(2, 'Tělo kosti'));
    expect(screen.getByText(item(rowName(1, 'Hlavice')))).toBeTruthy();
    await user().click(notice()!);
    expect((await saveDraft()).mainAreas).toEqual([
      { headingBlockId: 's1', ...choch },
      { headingBlockId: 's2', ...choch },
    ]);
  }, 30_000);

  it('from two changes are all listed and all come back with one undo', async () => {
    await two();
    await choose(rowName(1, 'Hlavice'), 'Holenní kost');
    await choose(rowName(3, 'Distální konec'), 'Holenní kost');
    expect(screen.getByText(`${item(rowName(1, 'Hlavice'))} ${item(rowName(3, 'Distální konec'))}`)).toBeTruthy();
    await user().click(notice()!);
    expect(notice()).toBeNull();
    // The focus goes to the first row that got its area back, not to <body>.
    expect(document.activeElement).toBe(panelRow('s1'));
    expect((await saveDraft()).mainAreas).toEqual(both);
  }, 30_000);

  it('what a save left out is not listed any more when the editor stays open', async () => {
    let release!: () => void;
    writeGate = new Promise<void>((resolve) => (release = resolve));
    await two();
    await choose(rowName(1, 'Hlavice'), 'Holenní kost');
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await user().type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), ' 2');
    release();
    await waitFor(() => expect(notice()).toBeNull());
    expect(currentLocation()).toBe('/chapters/c1/edit');
  }, 30_000);

  /** s1 with a model of its own and its area, s3 with an area only the other model could have (lost on femur). */
  const lost = { textureId: 'mask', areaId: 'a-tibia' };
  const removeOwn = (row: string) => modelAction(row, t('editor.models.remove'));
  const listed = (...rows: string[]) => screen.queryByText(rows.map(item).join(' '));

  it('undo: the default goes back to the one of the first area still listed, not of the first row', async () => {
    await openStored({
      mainModelId: 'tibia',
      subchapterModels: [{ headingBlockId: 's1', modelId: 'femur' }],
      mainAreas: [
        { headingBlockId: 's1', ...choch },
        { headingBlockId: 's3', ...lost },
      ],
    });
    await waitFor(() => expect(within(panelRow('s1')).getByText(value())).toBeTruthy());
    await choose(rowName(3, 'Distální konec'), 'Stehenní kost'); // s3 is dropped first, under tibia
    await change(main(), 'Stehenní kost');
    await removeOwn(rowName(1, 'Hlavice'));
    await change(main(), 'Holenní kost'); // then s1, under femur
    await user().click(notice()!);
    // s3 is back with tibia (its area is lost there, as before); s1 cannot come back without a model nobody chose.
    expect(screen.getByText(item(rowName(1, 'Hlavice')))).toBeTruthy();
    expect(within(panelRow('s3')).getByText(t('editor.mainArea.lost'))).toBeTruthy();
    for (const row of [rowName(1, 'Hlavice'), rowName(3, 'Distální konec')])
      expect(await rowActions(row)).not.toContain(t('editor.models.remove'));
  }, 30_000);

  it('undo does not replace a model just chosen for a subchapter; its area stays listed', async () => {
    await openStored({
      subchapterModels: [{ headingBlockId: 's3', modelId: 'tibia' }],
      mainAreas: [
        { headingBlockId: 's1', ...choch },
        { headingBlockId: 's3', ...lost },
      ],
    });
    await waitFor(() => expect(within(panelRow('s1')).getByText(value())).toBeTruthy());
    await change(main(), 'Holenní kost'); // s1 dropped under femur
    await removeOwn(rowName(3, 'Distální konec')); // s3 follows tibia, nothing lost
    await choose(rowName(3, 'Distální konec'), 'Stehenní kost'); // s3 dropped under tibia
    await user().click(notice()!);
    expect(
      screen.getByText(
        t('editor.mainArea.droppedItem', { row: rowName(3, 'Distální konec'), area: t('editor.mainArea.unknown') }),
      ),
    ).toBeTruthy();
    const saved = await saveDraft();
    expect([(saved as Record<string, unknown>)['mainModelId'], saved.subchapterModels, saved.mainAreas]).toEqual([
      'femur',
      [{ headingBlockId: 's3', modelId: 'femur' }],
      [{ headingBlockId: 's1', ...choch }],
    ]);
  }, 30_000);

  it('undo keeps a model chosen for a subchapter after the default took its area', async () => {
    await two();
    await change(main(), 'Holenní kost'); // both dropped under femur
    await choose(rowName(3, 'Distální konec'), 'Holenní kost');
    await user().click(notice()!);
    expect(listed(rowName(3, 'Distální konec'))).toBeTruthy();
    // Nothing more can be taken back: no button that does nothing, the row stays listed.
    expect(notice()).toBeNull();
    const saved = await saveDraft();
    expect([saved.subchapterModels, saved.mainAreas]).toEqual([
      [{ headingBlockId: 's3', modelId: 'tibia' }],
      [{ headingBlockId: 's1', ...choch }],
    ]);
  }, 30_000);

  it('a model of its own changed and the heading then deleted: nothing to undo, only the warning', async () => {
    await openStored({
      mainModelId: 'tibia',
      subchapterModels: [{ headingBlockId: 's1', modelId: 'femur' }],
      mainAreas: [{ headingBlockId: 's1', ...choch }],
    });
    await waitFor(() => expect(within(panelRow('s1')).getByText(value())).toBeTruthy());
    await change(rowName(1, 'Hlavice'), 'Holenní kost');
    expect(notice()).toBeTruthy();
    await type({ blocks: threeSubchapters().blocks.filter((b) => b.id !== 's1') });
    expect(notice()).toBeNull();
    expect(listed(rowName(1, 'Hlavice'))).toBeNull();
    const warning = t('editor.findings.SUBCHAPTER_MAIN_AREA_ORPHANED', { title: 'Hlavice', area: 'Velký chocholík' });
    // One warning, shown in "Kontrola" and in the panel of models.
    await openList();
    await waitFor(() => expect(screen.getAllByText(new RegExp(warning.slice(0, 30)))).toHaveLength(2));
  }, 30_000);

  it('without a default model, a dropped area of a deleted heading is still announced', async () => {
    await openStored({
      mainModelId: undefined,
      subchapterModels: [{ headingBlockId: 's1', modelId: 'femur' }],
      mainAreas: [{ headingBlockId: 's1', ...choch }],
    });
    await waitFor(() => expect(within(panelRow('s1')).getByText(value())).toBeTruthy());
    await removeOwn(rowName(1, 'Hlavice'));
    expect(notice()).toBeTruthy();
    await type({ blocks: threeSubchapters().blocks.filter((b) => b.id !== 's1') });
    const warning = t('editor.findings.SUBCHAPTER_MAIN_AREA_ORPHANED', { title: 'Hlavice', area: 'Velký chocholík' });
    // One warning, shown in "Kontrola" and in the panel of models.
    await openList();
    await waitFor(() => expect(screen.getAllByText(new RegExp(warning.slice(0, 30)))).toHaveLength(2));
  }, 30_000);

  it('areas of deleted headings alone show no notice, and do not decide the default', async () => {
    await two();
    await change(main(), 'Holenní kost');
    const blocks = threeSubchapters().blocks;
    await type({ blocks: blocks.slice(2) }); // s1 gone, s3 still listed
    expect(listed(rowName(2, 'Distální konec'))).toBeTruthy();
    await type({ blocks: blocks.slice(2, 4) }); // both gone
    expect(notice()).toBeNull();
  }, 30_000);

  it('a dropped area whose heading is then deleted is announced like any other of a deleted one', async () => {
    await openStored({ subchapterModels: [], mainAreas: [{ headingBlockId: 's1', ...choch }] });
    await waitFor(() => expect(within(panelRow('s1')).getByText(value())).toBeTruthy());
    await change(main(), 'Holenní kost');
    await type({ blocks: threeSubchapters().blocks.slice(2) });
    const warning = t('editor.findings.SUBCHAPTER_MAIN_AREA_ORPHANED', { title: 'Hlavice', area: 'Velký chocholík' });
    // One warning, shown in "Kontrola" and in the panel of models.
    await openList();
    await waitFor(() => expect(screen.getAllByText(new RegExp(warning.slice(0, 30)))).toHaveLength(2));
    expect(screen.queryByText(new RegExp(t('editor.mainArea.unknown')))).toBeNull();
  }, 30_000);

  it('undo gives a model of its own back to a heading with the id __proto__', async () => {
    await openStored({
      mainModelId: 'tibia',
      content: { blocks: [h1('__proto__', 'A'), p('p1', 'x')] },
      subchapterModels: [{ headingBlockId: '__proto__', modelId: 'femur' }],
      mainAreas: [{ headingBlockId: '__proto__', ...choch }],
    });
    await waitFor(() => expect(within(panelRow('__proto__')).getByText(value())).toBeTruthy());
    await removeOwn(rowName(1, 'A'));
    await user().click(notice()!);
    const saved = await saveDraft();
    expect([saved.subchapterModels, saved.mainAreas]).toEqual([
      [{ headingBlockId: '__proto__', modelId: 'femur' }],
      [{ headingBlockId: '__proto__', ...choch }],
    ]);
  }, 30_000);

  it('an area dropped while a save runs is not forgotten by it', async () => {
    let release!: () => void;
    writeGate = new Promise<void>((resolve) => (release = resolve));
    await openStored({ subchapterModels: [], mainAreas: [{ headingBlockId: 's1', ...choch }] });
    await waitFor(() => expect(within(panelRow('s1')).getByText(value())).toBeTruthy());
    await user().type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), ' 2');
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await choose(rowName(1, 'Hlavice'), 'Holenní kost');
    release();
    await waitFor(() =>
      expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toMatchObject({ title: t('editor.toast.savedEarlier') }),
    );
    expect(screen.getByText(item(rowName(1, 'Hlavice')))).toBeTruthy();
  }, 30_000);

  it('come back row by row as the rows get their model again', async () => {
    await two();
    await choose(rowName(1, 'Hlavice'), 'Holenní kost');
    await choose(rowName(3, 'Distální konec'), 'Holenní kost');
    await change(rowName(1, 'Hlavice'), 'Stehenní kost');
    await change(rowName(3, 'Distální konec'), 'Stehenní kost');
    expect(notice()).toBeNull();
    await change(main(), 'Holenní kost');
    // Both rows have a model of their own, so the default does not touch them.
    expect(notice()).toBeNull();
  }, 30_000);

  it('a choice in one dropped row leaves the other listed', async () => {
    await two();
    await change(main(), 'Holenní kost');
    await choose(rowName(1, 'Hlavice'), 'Stehenní kost');
    expect(screen.getByText(item(rowName(3, 'Distální konec')))).toBeTruthy();
    await modelAction(rowName(1, 'Hlavice'), t('editor.mainArea.remove'));
    await chooseArea(rowName(1, 'Hlavice'));
    expect(screen.getByText(item(rowName(3, 'Distální konec')))).toBeTruthy();
  }, 30_000);

  it('are dirty when only an area changed (the leave guard and the local draft)', async () => {
    await openStored();
    await chooseArea(rowName(1, 'Hlavice'));
    expect(screen.getByText(new RegExp(t('editor.status.dirty')))).toBeTruthy();
  }, 30_000);

  it('an area chosen while a save runs is kept as unsaved', async () => {
    let release!: () => void;
    writeGate = new Promise<void>((resolve) => (release = resolve));
    await openStored();
    await type(threeSubchapters());
    await user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await chooseArea(rowName(1, 'Hlavice'));
    release();
    await waitFor(() =>
      expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toMatchObject({ title: t('editor.toast.savedEarlier') }),
    );
    expect(currentLocation()).toBe('/chapters/c1/edit');
  }, 30_000);

  it('a refusal of the server goes to its row, and goes away with a change of the model', async () => {
    const usual = fetchSpy.getMockImplementation()!;
    onTestFinished(() => void fetchSpy.mockImplementation(usual));
    const refusal = {
      pointer: '/mainAreas/0',
      code: 'MAIN_AREA_MISSING',
      params: { place: 'subchapter', title: 'Hlavice' },
    };
    fetchSpy.mockImplementation(async (input, init) => {
      const response = await usual(input, init);
      return init?.method === 'PUT' ? problem(422, 'CONTENT_INVALID', [refusal]) : response;
    });
    await openStored({ mainAreas: [{ headingBlockId: 's1', ...choch }] });
    await waitFor(() => expect(within(panelRow('s1')).getByText(value())).toBeTruthy());
    await saveDraft();
    const lost = t('editor.findings.MAIN_AREA_MISSING', { place: 'subchapter', title: 'Hlavice' });
    await waitFor(() => expect(screen.getAllByText(new RegExp(lost)).length).toBeGreaterThan(0));
    await openList();
    await user().click(screen.getByRole('button', { name: t('editor.check.goTo') }));
    expect(document.activeElement).toBe(panelRow('s1'));
    await change(main(), 'Holenní kost');
    expect(screen.queryByText(new RegExp(lost))).toBeNull();
  }, 30_000);

  it('while the models cannot be read, a stored area is not called missing areas', async () => {
    batchStatus = 500;
    await openStored({ mainAreas: [{ headingBlockId: 's1', ...choch }] });
    await waitFor(() => expect(screen.getByText(t('editor.models.error'))).toBeTruthy());
    expect(within(panelRow('s1')).getByText(t('editor.mainArea.pending'))).toBeTruthy();
    expect(screen.queryByText(t('editor.mainArea.noAreas'))).toBeNull();
  }, 30_000);

  it('heading ids that name object members have no area out of nothing', async () => {
    await openStored({
      subchapterModels: [],
      content: { blocks: [h1('constructor', 'A'), p('p1', 'x'), h1('toString', 'B'), p('p2', 'y')] },
    });
    await waitFor(() => expect(rowControl(rowName(1, 'A')).getAttribute('aria-haspopup')).not.toBe('dialog'));
    await waitFor(async () => expect(await rowActions(rowName(1, 'A'))).toContain(t('editor.mainArea.choose')));
    expect(screen.queryByText(t('editor.mainArea.lost'))).toBeNull();
  }, 30_000);

  it('a lost area of a heading without text is not reported as the introduction', async () => {
    await openStored({
      content: { blocks: [h1('s1', ''), p('p1', 'x')] },
      subchapterModels: [],
      mainAreas: [{ headingBlockId: 's1', textureId: 'mask', areaId: 'a-gone' }],
    });
    const lost = t('editor.findings.MAIN_AREA_MISSING', { place: 'untitled', title: '' });
    await openList();
    await waitFor(() => expect(screen.getAllByText(lost).length).toBeGreaterThan(0));
    expect(lost).not.toBe(t('editor.findings.MAIN_AREA_MISSING', { place: 'intro', title: '' }));
  }, 30_000);

  const openRestore = async () => {
    const dialog = await openHistory();
    await askRestore(dialog);
    return dialog;
  };

  it('the restore judges the saved default model also when the form has another', async () => {
    await openStored({
      subchapterModels: [],
      mainAreas: [{ headingBlockId: null, textureId: 'mask', areaId: 'a-gone' }],
    });
    await change(main(), 'Holenní kost');
    const dialog = await openRestore();
    await waitFor(() =>
      expect(
        within(dialog).getByRole('list', { name: t('editor.history.confirmAreas', { count: 1, version: 2 }) }),
      ).toBeTruthy(),
    );
  }, 30_000);

  it('the restore says it could not check the areas while the models are not read', async () => {
    batchStatus = 500;
    await openStored({ mainAreas: [{ headingBlockId: null, ...choch }] });
    const dialog = await openRestore();
    expect(within(dialog).getByText(t('editor.history.areasUnchecked'))).toBeTruthy();
  }, 30_000);

  it('the restore confirmation lists the main areas that cannot be kept (CH-052)', async () => {
    // Version 2 has no headings; the introduction keeps its area, unless the model no longer has it.
    await openStored({
      subchapterModels: [],
      mainAreas: [
        { headingBlockId: null, textureId: 'mask', areaId: 'a-gone' },
        { headingBlockId: 's1', ...choch },
      ],
    });
    const dialog = await openHistory();
    await askRestore(dialog);
    const name = t('editor.history.confirmAreas', { count: 2, version: 2 });
    await waitFor(() =>
      expect(
        within(within(dialog).getByRole('list', { name }))
          .getAllByRole('listitem')
          .map((li) => li.textContent),
      ).toEqual([
        t('editor.history.confirmArea', { row: t('editor.models.intro'), area: t('editor.mainArea.unknown') }),
        t('editor.history.confirmArea', { row: 'Hlavice', area: 'Velký chocholík' }),
      ]),
    );
  }, 30_000);
});

// #552: what the editor hands to the parts it is made of.
describe('the wiring of the editor’s parts (#552)', () => {
  const nameBox = () => screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) });
  const press = (name: string) => user().click(screen.getByRole('button', { name }));

  it('a save or the preview takes the freshest document, also one the editor has not reported', async () => {
    await openStored();
    editor.current = { blocks: [p('late', 'Jen v editoru.')] };
    await press(t('editor.actions.preview'));
    expect(await screen.findByText('Jen v editoru.')).toBeTruthy();
  });

  it('an older create that was stored leaves the form changed, also when only the content differs', async () => {
    lostCreates = 1;
    const real = fetchSpy.getMockImplementation()!;
    onTestFinished(() => void fetchSpy.mockImplementation(real));
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method !== 'PUT') return real(input, init);
      await real(input, init);
      return problem(500, 'INTERNAL_ERROR');
    });
    await openNew();
    // Given only when a save asks for it, so the form itself never heard of a change.
    editor.current = { blocks: [p('p1', 'Text v editoru.')] };
    await user().type(nameBox(), 'Nov');
    await pickModel(t('editor.models.main'), 'Stehenní kost');
    await areasRead();
    await press(t('editor.actions.saveDraft'));
    await screen.findByText(t('editor.saveFailed'));
    // As the chapter read back holds it: only its content differs from the form, which was never typed into.
    await user().type(nameBox(), 'á');
    await press(t('editor.actions.saveDraft'));
    await waitFor(() => expect(sent('PUT', '/api/chapters/new1')).toHaveLength(1));
    await waitFor(() => expect(currentLocation()).toBe('/chapters/new1/edit'));
    await press(t('editor.actions.cancel'));
    expect(await screen.findByRole('alertdialog', { name: t('editor.leave.title') })).toBeTruthy();
  }, 30_000);

  it('the delete button of its dialog is pending while the delete runs', async () => {
    const real = fetchSpy.getMockImplementation()!;
    onTestFinished(() => void fetchSpy.mockImplementation(real));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'DELETE') await gate;
      return real(input, init);
    });
    await openStored();
    await press(t('editor.actions.delete'));
    const dialog = await screen.findByRole('alertdialog', { name: /^Smazat kapitolu „.+“\?$/ });
    const confirm = () => within(dialog).getByRole('button', { name: new RegExp(t('editor.deleteDialog.confirm')) });
    await user().click(confirm());
    expect(within(confirm()).getByRole('progressbar')).toBeTruthy();
    await act(async () => release());
  });

  it('the conflict dialog unfolds the differences and folds them again', async () => {
    updateStatus = 409;
    await openStored();
    await user().type(nameBox(), ' II');
    await press(t('editor.actions.saveDraft'));
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
    await user().click(within(dialog).getByRole('button', { name: t('editor.conflict.showDiff') }));
    await user().click(within(dialog).getByRole('button', { name: t('editor.conflict.hideDiff') }));
    expect(within(dialog).getByRole('button', { name: t('editor.conflict.showDiff') })).toBeTruthy();
  });

  it('the bar counts the subchapters and the distinct models of the form, also one that is not found', async () => {
    await openStored({ modelIds: ['femur', 'ghost'], subchapterModels: [{ headingBlockId: 's2', modelId: 'ghost' }] });
    await waitFor(() => expect(within(panelRow('s2')).getByText(t('editor.models.unknown'))).toBeTruthy());
    expect(screen.getByText(t('editor.status.summary', { subchapters: 3, models: 2 }))).toBeTruthy();
  });

  it('a restore of a published chapter whose answer is lost is recognised as done', async () => {
    const real = fetchSpy.getMockImplementation()!;
    onTestFinished(() => void fetchSpy.mockImplementation(real));
    fetchSpy.mockImplementation(async (input, init) => {
      const response = await real(input, init);
      if (String(input).includes('/restore')) throw new TypeError('Failed to fetch');
      return response;
    });
    await openStored({ state: 'published' });
    const dialog = await openHistory();
    await askRestore(dialog);
    await user().click(within(dialog).getByRole('button', { name: t('editor.history.confirm') }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: t('editor.history.title') })).toBeNull());
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: t('editor.history.restored', { version: 2 }) }),
    );
  });
});

describe('a save that takes long (#764)', () => {
  it('is said in the bar at the pressed button, which stays in reach of the keyboard', async () => {
    let release!: () => void;
    writeGate = new Promise((resolve) => (release = resolve));
    await openStored();
    await user().type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), '!');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    const button = screen.getByRole('button', { name: t('editor.actions.saveDraft') });
    await userEvent.setup({ advanceTimers: (ms) => void vi.advanceTimersByTime(ms) }).click(button);
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    const bar = screen.getByRole('region', { name: t('editor.actions.label') });
    expect(within(bar).getByText(i18n.t('common:save.slow.title'))).toBeTruthy();
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    vi.useRealTimers();
    await act(async () => release());
  });
});

describe('CH-033: a pasted picture that fails while a save waits for it stops the save', () => {
  const picture: ChapterContent = { blocks: [p('p1', 'Text.'), p('pic', 'Obrázek.')] };
  const without: ChapterContent = { blocks: [p('p1', 'Text.')] };
  const nameField = () => screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) });
  const press = (key: string) => user().click(screen.getByRole('button', { name: t(key) }));
  const open = async (chapter: Record<string, unknown> = {}) => {
    await openStored({ subchapterModels: [], modelIds: ['femur'], content: without, ...chapter });
    await areasRead();
  };
  /** A picture is in the text and on its way; returns what makes its upload fail. */
  async function uploading() {
    await type(picture);
    let fail!: () => void;
    editor.uploading = new Promise<void>((resolve) => (fail = resolve)).then(() => {
      editor.uploading = undefined;
      editor.lost++;
      editor.current = without;
      editor.pending = () => editor.props!.onChange(without);
    });
    return () => act(async () => fail());
  }
  /** Nothing was sent, the editor is still here and the notice has the focus. */
  async function stopped() {
    const notice = await screen.findByText(t('editor.picturesLost.title'));
    await waitFor(() => expect(document.activeElement?.contains(notice)).toBe(true));
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByText(i18n.t('chapters:editor.picturesLost.text', { count: 1 }))).toBeTruthy();
    expect(sent('PUT', '/api/chapters/c1')).toHaveLength(0);
    expect(sent('POST', '/api/chapters/c1/publish')).toHaveLength(0);
    expect(currentLocation()).toBe('/chapters/c1/edit');
  }
  const savedWithoutIt = async () => {
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
    expect(sent('PUT', '/api/chapters/c1')[0]!.body).toMatchObject({ content: without });
  };

  it.each([
    ['a draft', {}, 'editor.actions.saveDraft'],
    ['a published chapter', { state: 'published' }, 'editor.actions.savePublished'],
  ])('%s: nothing is sent; the next press saves without the picture', async (_, chapter, button) => {
    await open(chapter);
    const fail = await uploading();
    await press(button);
    await fail();
    await stopped();
    await press(button);
    await savedWithoutIt();
    expect(screen.queryByText(t('editor.picturesLost.title'))).toBeNull();
  });

  it('a publish does not go on to its dialog; the next press does', async () => {
    await open();
    const fail = await uploading();
    await press('editor.actions.publish');
    await fail();
    await stopped();
    expect(screen.queryByRole('dialog')).toBeNull();
    await press('editor.actions.publish');
    expect(await screen.findByRole('dialog', { name: t('editor.publishDialog.titlePlain') })).toBeTruthy();
  });

  it('saving from the question about leaving: the author stays, and the destination is given up', async () => {
    await open();
    const fail = await uploading();
    await press('editor.actions.cancel');
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.leave.title') });
    await user().click(within(dialog).getByRole('button', { name: t('editor.leave.saveDraft') }));
    await fail();
    await stopped();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    // A later save goes to the chapter's page as any save does, not to where "Zrušit" led.
    await user().type(nameField(), ' II');
    await press('editor.actions.saveDraft');
    await savedWithoutIt();
    expect(currentLocation()).toBe('/chapters/c1/edit');
  });

  it('failed behind the open question about leaving: saving from it stops too', async () => {
    await open();
    const fail = await uploading();
    await press('editor.actions.cancel');
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.leave.title') });
    await fail();
    await user().click(within(dialog).getByRole('button', { name: t('editor.leave.saveDraft') }));
    await stopped();
    await press('editor.actions.saveDraft');
    await savedWithoutIt();
  });

  it('a picture that failed before the press does not hold the save', async () => {
    await open();
    const fail = await uploading();
    await fail();
    await user().type(nameField(), ' II');
    await press('editor.actions.saveDraft');
    await savedWithoutIt();
    expect(screen.queryByText(t('editor.picturesLost.title'))).toBeNull();
  });

  it('pasted after the request left: the editor stays with the earlier version saved', async () => {
    await open();
    await user().type(nameField(), ' II');
    let release!: () => void;
    writeGate = new Promise<void>((resolve) => (release = resolve));
    await press('editor.actions.saveDraft');
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
    const fail = await uploading();
    await act(async () => release());
    await fail();
    await waitFor(() =>
      expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toMatchObject({ title: t('editor.toast.savedEarlier') }),
    );
    expect(currentLocation()).toBe('/chapters/c1/edit');
  });
});

describe('the quiet check (#994, CH-059)', () => {
  const lost = p('x', `Leží tu ${area('a-gone')}.`);
  const panel = () => within(screen.getByRole('region', { name: t('editor.check.title') }));
  const toggle = () => panel().queryByRole('button', { name: t('editor.check.list') });
  const long = (blocks: unknown[]) => openStored({ subchapterModels: [], content: { blocks } });
  const save = () => user().click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
  const remaining = () => panel().queryByText(new RegExp(`^${t('editor.check.remaining')}`));

  it('a new chapter says neutrally what is left, and each word leads to its field', async () => {
    await openNew();
    expect(remaining()!.textContent).toBe(
      `${t('editor.check.remaining')} ${t('editor.check.todo.name')}, ${t('editor.check.todo.model')}, ${t('editor.check.todo.text')}`,
    );
    expect(panel().getByRole('status').textContent).toBe(remaining()!.textContent);
    expect(toggle()).toBeNull();
    expect(screen.queryByText(t('editor.findings.CHAPTER_TITLE_EMPTY'))).toBeNull();
    await user().click(panel().getByRole('button', { name: t('editor.check.todo.name') }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) })),
    );
  });

  it('a refused save lists every error by the buttons and says it at the text', async () => {
    await openNew();
    await save();
    const notice = await screen.findByText(t('editor.blocked.title'));
    expect(document.activeElement?.contains(notice)).toBe(true);
    for (const code of ['CHAPTER_TITLE_EMPTY', 'CHAPTER_MAIN_MODEL_MISSING'] as const) {
      const bar = notice.closest<HTMLElement>('[data-mish-save-bar]')!;
      expect(within(bar).getByRole('button', { name: t(`editor.findings.${code}`) })).toBeTruthy();
    }
    // At the editor itself, beside the list by the buttons.
    expect(screen.getByText(t('editor.findings.CHAPTER_CONTENT_EMPTY'), { selector: 'p' })).toBeTruthy();
    expect(remaining()).toBeNull();
    expect(panel().getByRole('status').textContent).toBe(t('editor.check.summary', { errors: 3, warnings: 0 }));
  });

  it('marks at once the subchapter that holds something broken', async () => {
    await long([h1('s1', 'Hlavice'), lost]);
    await waitFor(() => expect(within(panelRow('s1')).getByText(t('editor.models.faulty'))).toBeTruthy());
    await save();
    expect(await screen.findByText(t('editor.blocked.title'))).toBeTruthy();
    expect(within(panelRow('s1')).getByText(t('editor.models.faulty'))).toBeTruthy();
  });

  it('is closed to the counts however little there is, and opens only when asked', async () => {
    await long([lost]);
    await waitFor(() => expect(toggle()).not.toBeNull());
    expect(toggle()!.getAttribute('aria-expanded')).toBe('false');
    expect(panel().getByRole('status').textContent).toBe(t('editor.check.summary', { errors: 1, warnings: 0 }));
    await save();
    expect(await screen.findByText(t('editor.blocked.title'))).toBeTruthy();
    expect(toggle()!.getAttribute('aria-expanded')).toBe('false');
    expect(sent('PUT', '/api/chapters/c1')).toHaveLength(0);
  });

  it('says all is well in one line, with no list', async () => {
    await openStored({
      subchapterModels: ['s1', 's2', 's3'].map((headingBlockId) => ({ headingBlockId, modelId: 'femur' })),
    });
    await areasRead();
    await waitFor(() => expect(toggle()).toBeNull());
    expect(panel().getByRole('status').textContent).toBe(t('editor.check.summary', { errors: 0, warnings: 0 }));
  });

  it('every kind of finding has its words', () => {
    const codes = [...Object.keys(SEVERITY), 'CHAPTER_MAIN_MODEL_MISSING', 'DOCUMENT_TOO_LARGE'];
    const other = t('editor.check.kind', { code: 'SOMETHING_NEW' });
    for (const code of codes) expect(t('editor.check.kind', { code }), code).not.toBe(other);
  });
});

describe('editing by subchapter (CH-060)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    editor.shownBlocks = [];
  });

  const rows = () => [...document.querySelectorAll('[data-row]')].map((el) => el.getAttribute('data-row'));
  const byPart = (value: boolean) => act(() => editor.props!.onByPartChange(value));
  const show = (key: string) => act(() => editor.props!.onPartChange(key));

  it('starts with the whole chapter, with the model of the part the editor shows', async () => {
    await openStored();
    expect(editor.props!.byPart).toBe(false);
    expect(rows()).toEqual(['main', 's1', 's2', 's3']);
    await show('s2');
    expect(rows()).toEqual(['main', 's2']);
  });

  it('puts the model and the main area of the shown subchapter beside the text, and remembers the way', async () => {
    await openStored();
    await byPart(true);
    await show('s2');
    expect(rows()).toEqual(['main', 's2']);
    expect(within(screen.getByTestId('beside')).getByText('Holenní kost')).toBeTruthy();
    cleanup();
    editor.props = undefined;
    await openStored();
    expect(editor.props!.byPart).toBe(true);
  });

  it('opens the subchapter of a finding before its place among the models', async () => {
    window.localStorage.setItem('mish.chapters.editorByPart', '1');
    await openStored({ subchapterModels: [] });
    await show('s3');
    await openList();
    const assign = await screen.findAllByRole('button', { name: t('editor.check.assign') });
    // A frame that comes after the render, as in a browser (this file's frames run at once).
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => window.setTimeout(() => cb(0), 20));
    editor.showLater = 60;
    await user().click(assign[0]!);
    expect(editor.shownBlocks).toEqual(['s1']);
    await waitFor(() => expect(rows()).toEqual(['main', 's1']));
    editor.showLater = 0;
    // At the subchapter's row, not at the whole panel.
    await waitFor(() => expect((document.activeElement as HTMLElement).dataset['row']).toBe('s1'));
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 0));
  });

  it('with errors the line of the check says only the errors', () => {
    expect(t('editor.check.summary', { errors: 2, warnings: 0 })).toBe('2 chyby brání uložení');
  });

  it('keeps the way of editing when the local draft is restored', async () => {
    window.localStorage.setItem('mish.chapters.editorByPart', '1');
    await openStored();
    await user().type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), ' 2');
    await type(threeSubchapters('chocholík'));
    act(() => void window.dispatchEvent(new Event('pagehide')));
    await waitFor(() => expect(drafts.store!.data.size).toBe(1));
    cleanup();
    editor.props = undefined;
    await openStored();
    await user().click(await screen.findByRole('button', { name: t('editor.localDraft.restore') }));
    await waitFor(() => expect(editor.props!.byPart).toBe(true));
    expect(screen.getByTestId('beside')).toBeTruthy();
  });
});

describe('the chapter editor with the outline (CH-060)', () => {
  beforeEach(() => window.localStorage.clear());
  const name = () => screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')), hidden: true });

  it('has the check in the bar by the saving buttons', async () => {
    await openStored();
    const bar = screen.getByRole('region', { name: t('editor.actions.label') });
    expect(within(bar).getByRole('region', { name: t('editor.check.title') })).toBeTruthy();
  });

  it('keeps the name above the first part only, and says it in a line elsewhere', async () => {
    window.localStorage.setItem('mish.chapters.editorByPart', '1');
    await openStored();
    await act(() => editor.props!.onPartChange('s1'));
    expect(name().closest('[hidden]')).toBeNull();
    await act(() => editor.props!.onPartChange('s2'));
    expect(name().closest('[hidden]')).not.toBeNull();
    expect(screen.getByText((name() as HTMLInputElement).value, { selector: 'p' })).toBeTruthy();
    // An empty name is to be filled in from anywhere.
    fireEvent.change(name(), { target: { value: '' } });
    expect(name().closest('[hidden]')).toBeNull();
  });

  it('marks a warning at its subchapter, but not a missing model', async () => {
    const head = (id: string, text: string) => ({ id, type: 'header', data: { text, level: 1 } });
    const content = { blocks: [head('s1', 'Prázdná'), head('s2', 'Tělo'), p('p2', 'Text.')] };
    await openStored({ content, subchapterModels: [] });
    // s1 has no text; neither has a model of its own, which alone marks nothing.
    await waitFor(() => expect([...editor.props!.warned!]).toEqual(['s1']));
  });

  it('opens the outline for a finding of a subchapter’s model', async () => {
    await openStored({ subchapterModels: [] });
    await openList();
    editor.outlineShown = 0;
    await user().click((await screen.findAllByRole('button', { name: t('editor.check.assign') }))[0]!);
    expect(editor.outlineShown).toBe(1);
  });
});

describe('"Zrušit publikování" of a chapter', () => {
  const button = () => screen.queryByRole('button', { name: t('editor.unpublish.open') });
  const nameField = () => screen.getByRole<HTMLInputElement>('textbox', { name: new RegExp(t('editor.basics.name')) });
  async function confirm() {
    await user().click(button()!);
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.unpublish.title') });
    await user().click(within(dialog).getByRole('button', { name: t('editor.unpublish.confirm') }));
    return dialog;
  }

  it('stands in the bar of a published chapter only, for whoever may publish it', async () => {
    await openStored();
    expect(button()).toBeNull();
    cleanup();
    await openStored({ state: 'published', ownerId: 'dana-sub', myRight: 'edit' });
    expect(button()).toBeNull();
  });

  it('asks, makes the chapter a draft and keeps what is not saved yet', async () => {
    await openStored({ state: 'published' });
    await user().type(nameField(), ' II');
    const dialog = await confirm();
    expect(dialog.textContent).toContain(t('editor.unpublish.unsaved'));
    await waitFor(() => expect(sent('POST', '/api/chapters/c1/unpublish')).toHaveLength(1));
    expect(sent('POST', '/api/chapters/c1/unpublish')[0]!.body).toEqual({ version: 3 });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(button()).toBeNull();
    expect(nameField().value).toBe('Stehenní kost II');
    const draft = await screen.findByRole('button', { name: t('editor.actions.saveDraft') });
    await waitFor(() => expect(document.activeElement).toBe(draft));
    // The next save is over the version the unpublishing made.
    await user().click(draft);
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
    expect(sent('PUT', '/api/chapters/c1')[0]!.body).toMatchObject({ version: 4 });
  });

  it('a refusal stays in the dialog, and the chapter stays published', async () => {
    unpublishStatus = 403;
    await openStored({ state: 'published' });
    const dialog = await confirm();
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(button()).not.toBeNull();
  });

  it('with nothing unsaved says nothing about it, and the other pages read the chapter again', async () => {
    const queryClient = testQueryClient();
    const emit = vi.spyOn(events, 'emit');
    await openStored({ state: 'published' }, queryClient);
    queryClient.setQueryData(getListChaptersQueryKey(), { elements: [] });
    const dialog = await confirm();
    expect(dialog.textContent).not.toContain(t('editor.unpublish.unsaved'));
    await waitFor(() => expect(button()).toBeNull());
    expect(queryClient.getQueryData(getListChaptersQueryKey())).toBeUndefined();
    expect(emit).toHaveBeenCalledWith('content:changed', { kind: 'chapter', id: 'c1' });
    emit.mockRestore();
  });

  it('cannot be closed while the request is on its way', async () => {
    let open!: () => void;
    unpublishGate = new Promise<void>((resolve) => (open = resolve));
    await openStored({ state: 'published' });
    const dialog = await confirm();
    const back = within(dialog).getAllByRole('button', { name: t('editor.unpublish.back') });
    for (const control of back) expect(control.hasAttribute('disabled')).toBe(true);
    await user().keyboard('{Escape}');
    expect(screen.getByRole('alertdialog', { name: t('editor.unpublish.title') })).toBeTruthy();
    await act(async () => open());
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('a lost answer of a done request: the chapter is read and shown as a draft, the unsaved text stays', async () => {
    unpublishStatus = 0;
    unpublishDone = true;
    await openStored({ state: 'published' });
    await user().type(nameField(), ' II');
    await confirm();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(button()).toBeNull();
    expect(nameField().value).toBe('Stehenní kost II');
    await user().click(await screen.findByRole('button', { name: t('editor.actions.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
    expect(sent('PUT', '/api/chapters/c1')[0]!.body).toMatchObject({ version: 4 });
  });

  it('a lost answer with the chapter unchanged is said; done later, the next save goes over it', async () => {
    unpublishStatus = 0;
    await openStored({ state: 'published' });
    await user().type(nameField(), ' II');
    const dialog = await confirm();
    expect((await within(dialog).findByRole('alert')).textContent).toBe(t('editor.unpublish.unknown'));
    // The request arrives after all.
    stored = { ...stored, version: 4, state: 'draft' };
    await user().click(
      within(dialog)
        .getAllByRole('button', { name: t('editor.unpublish.back') })
        .at(-1)!,
    );
    await user().click(screen.getByRole('button', { name: t('editor.actions.savePublished') }));
    const warnings = await screen.findByRole('alertdialog', { name: t('editor.publishDialog.title') });
    await user().click(within(warnings).getByRole('button', { name: t('editor.publishDialog.confirm') }));
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(1));
    expect(sent('PUT', '/api/chapters/c1')[0]!.body).toMatchObject({ version: 4 });
  });

  it('a save over a lost unpublishing does not say that the chapter is published', async () => {
    vi.mocked(showToast).mockClear();
    unpublishStatus = 0;
    const usual = fetchSpy.getMockImplementation()!;
    onTestFinished(() => void fetchSpy.mockImplementation(usual));
    // The answer to unpublishing and the read that follows it are lost; the chapter is a draft all the same.
    let lost = false;
    fetchSpy.mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'https://app');
      if (url.pathname === '/api/chapters/c1/unpublish') lost = true;
      else if (lost && url.pathname === '/api/chapters/c1' && !init?.method?.startsWith('P')) {
        lost = false;
        stored = { ...stored, version: 4, state: 'draft' };
        throw new TypeError('Failed to fetch');
      }
      if (url.pathname === '/api/chapters/c1' && init?.method === 'PUT') {
        await usual(input, init);
        return json({ ...stored, version: 5 });
      }
      return usual(input, init);
    });
    await openStored({ state: 'published' });
    await user().type(nameField(), ' II');
    const dialog = await confirm();
    expect((await within(dialog).findByRole('alert')).textContent).toBe(t('editor.unpublish.unknown'));
    await user().click(
      within(dialog)
        .getAllByRole('button', { name: t('editor.unpublish.back') })
        .at(-1)!,
    );
    await user().click(screen.getByRole('button', { name: t('editor.actions.savePublished') }));
    const warnings = await screen.findByRole('alertdialog', { name: t('editor.publishDialog.title') });
    await user().click(within(warnings).getByRole('button', { name: t('editor.publishDialog.confirm') }));
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ title: t('editor.toast.saved') })),
    );
    expect(showToast).not.toHaveBeenCalledWith(expect.objectContaining({ title: t('editor.toast.published') }));
  });

  it('after the conflict is closed, a narrow bar gives the keyboard to its menu', async () => {
    unpublishStatus = 409;
    await openStored({ state: 'published' });
    await confirm();
    const conflict = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
    // A narrow bar hides the button (CSS, which jsdom does not apply): it takes no focus.
    const hidden = document.querySelector<HTMLElement>('[data-opens="unpublish"]')!;
    hidden.focus = () => undefined;
    await user().click(within(conflict).getByRole('button', { name: t('editor.conflict.back') }));
    const menu = screen.getByRole('button', { name: i18n.t('common:saveBar.more') });
    await waitFor(() => expect(document.activeElement).toBe(menu));
  });

  it('a chapter changed meanwhile opens the conflict', async () => {
    unpublishStatus = 409;
    await openStored({ state: 'published' });
    await confirm();
    expect(await screen.findByRole('alertdialog', { name: t('editor.conflict.title') })).toBeTruthy();
  });
});

describe('storing a draft keeps the author in the editor (CH-077)', () => {
  const saveDraft = () => screen.getByRole('button', { name: t('editor.actions.saveDraft') });
  const nameField = () => screen.getByRole('textbox', { name: new RegExp(`^${t('editor.basics.name')}`) });
  const dirtyMark = () => screen.queryByText(`· ${t('editor.status.dirty')}`);
  const toast = (title: string) => ({ tone: 'success', title: t(title) });

  beforeEach(() => void vi.mocked(showToast).mockClear());

  it('a new chapter takes its own address; the editor stays and the next save changes the same chapter', async () => {
    await openNew();
    await user().type(nameField(), 'Femur ');
    await type(threeSubchapters());
    await pickModel(t('editor.models.main'), 'Stehenní kost');
    const box = screen.getByRole('textbox', { name: t('editor.content.label') });
    const entries = window.history.length;

    // A second press while the create is on its way sends nothing.
    const usual = fetchSpy.getMockImplementation()!;
    onTestFinished(() => void fetchSpy.mockImplementation(usual));
    let answer!: () => void;
    const slow = new Promise<void>((resolve) => (answer = resolve));
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'POST') await slow;
      return usual(input, init);
    });
    await user().dblClick(saveDraft());
    await act(async () => answer());
    await waitFor(() => expect(currentLocation()).toBe('/chapters/new1/edit'));
    await waitFor(() => expect(showToast).toHaveBeenCalled());
    expect(sent('POST', '/api/chapters')).toHaveLength(1);
    expect(sent('PUT', '/api/chapters/new1')).toHaveLength(0);
    expect(window.history.length).toBe(entries);
    // The same editor, not one read again.
    expect(screen.getByRole('textbox', { name: t('editor.content.label') })).toBe(box);
    expect(sent('GET', '/api/chapters/new1')).toHaveLength(0);
    expect(document.activeElement).toBe(saveDraft());
    expect(showToast).toHaveBeenLastCalledWith(toast('editor.toast.created'));
    // The space the save leaves out is no unsaved change.
    expect(dirtyMark()).toBeNull();

    await user().type(nameField(), '2');
    await user().click(saveDraft());
    await waitFor(() => expect(sent('PUT', '/api/chapters/new1')).toHaveLength(1));
    expect(sent('PUT', '/api/chapters/new1')[0]!.body).toMatchObject({ name: 'Femur 2', version: 1 });
    await waitFor(() => expect(showToast).toHaveBeenLastCalledWith(toast('editor.toast.saved')));
    expect(sent('POST', '/api/chapters')).toHaveLength(1);
    await waitFor(() => expect(items()).toEqual([]));
  });

  it('a stored draft is saved again and again; nothing is asked on the way to its page', async () => {
    await openStored();
    await areasRead();
    await user().type(nameField(), ' a');
    await user().click(saveDraft());
    await waitFor(() => expect(showToast).toHaveBeenLastCalledWith(toast('editor.toast.saved')));
    expect(currentLocation()).toBe('/chapters/c1/edit');
    expect(dirtyMark()).toBeNull();
    await waitFor(() => expect(items()).toEqual([]));

    await user().type(nameField(), 'b');
    await user().click(saveDraft());
    await waitFor(() => expect(sent('PUT', '/api/chapters/c1')).toHaveLength(2));
    expect(sent('PUT', '/api/chapters/c1')[1]!.body).toMatchObject({ name: 'Stehenní kost ab', version: 4 });
    await waitFor(() => expect(dirtyMark()).toBeNull());
    await user().click(screen.getByRole('button', { name: t('editor.actions.show') }));
    await waitFor(() => expect(currentLocation()).toBe('/chapters/c1'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('the model of a deleted heading, which the save leaves out, is no unsaved change', async () => {
    await openStored();
    await areasRead();
    const blocks = threeSubchapters().blocks.filter((b) => b.id !== 's2');
    await type({ blocks });
    await user().click(saveDraft());
    await waitFor(() => expect(showToast).toHaveBeenLastCalledWith(toast('editor.toast.saved')));
    expect(sent('PUT', '/api/chapters/c1')[0]!.body).toMatchObject({ subchapterModels: [] });
    expect(currentLocation()).toBe('/chapters/c1/edit');
    expect(dirtyMark()).toBeNull();
  });
});
