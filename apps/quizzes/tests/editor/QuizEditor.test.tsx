// @vitest-environment jsdom
import { getAuthClient } from '@mish/auth';
import { focusManager, QueryClient, QueryObserver } from '@tanstack/react-query';
import { act, cleanup, configure, fireEvent, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import { getGetModelQueryOptions } from '@mish/api-client/models';
import { SAME_PAGE_STATE } from '@mish/ui/page';
import type { I18n } from '@mish/i18n';
import type { DraftRecord, DraftStore } from '@mish/ui/local-draft';
import { closeToast, showToast } from '@mish/ui/toast';
import { XSS_CORPUS } from '../../../../packages/content/src/test/xss-corpus';
import { fakeAuth, tokensFor } from '../auth';
import {
  browserRemote,
  browserStep,
  currentLocation,
  followFragment,
  goTo,
  loadI18n,
  remote,
  testQueryClient,
} from '../render';
import { fromQuiz } from '../../src/editor/draft';

// The editor over a fake API: what the teacher types, what is sent, what the server answers. The 3D scene is not under
// test here (the viewer package tests it); the stand-in lets a test click an area as a click on the model would.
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

/** The copy this page wrote for an item: under a key of its own (#1080). */
const written = (key: string) => [...drafts.store!.data].find(([at]) => at.startsWith(`${key}~@`))?.[1];
/** The items copies are kept for, without the part that says which page wrote them. */
const items = () => [...drafts.store!.data.keys()].map((at) => at.replace(/~@[^~]*$/, ''));

// #234: the toast entry is a light stand-in that loads the queue on the first toast; the notice is judged by the call.
vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  closeToast: vi.fn(),
  showToast: vi.fn(),
}));

vi.mock('../../src/editor/TextureScene', () => ({
  default: (props: { onSelect: (color: string) => void }) => (
    <button type="button" onClick={() => props.onSelect('#00ff00')}>
      scene-click-green
    </button>
  ),
}));

interface Call {
  method: string;
  url: URL;
  body: unknown;
  headers: Headers;
}
let calls: Call[];
let stored: Record<string, unknown> | null;
/** Set: the author's copy of the quiz answers with this status (a read that fails on the server's side, 5xx). */
let readStatus: number;
/** #646: the created quiz new1 has been deleted. */
let gone: boolean;
/** #443: the model m1 answers with this status (200: the model); a set gate holds its reads. */
let modelStatus: number;
let modelGate: Promise<void> | null;
/** #443: the model m1 has no texture with areas (the texture select stays disabled). */
let modelBare: boolean;
let replies: {
  update: () => Response;
  publish: () => Response;
  create?: () => Response;
  reload?: () => Record<string, unknown>;
};

const json = (body: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const problem = (status: number, code: string, errors?: unknown[]) =>
  json({ type: 'about:blank', title: code, status, code, ...(errors ? { errors } : {}) }, status);

const sphere = {
  id: 'm1',
  name: 'Ukázková koule',
  state: 'published',
  version: 2,
  model: { id: 'f1' },
  otherTextures: [
    {
      id: 't1',
      name: 'Oblasti',
      textureFileId: 'tf1',
      csvContent: '#ff0000;Severní pól\n#00ff00;Rovník\n',
      areas: [
        { areaId: 'a-pol', color: '#ff0000', name: 'Severní pól' },
        { areaId: 'a-rovnik', color: '#00ff00', name: 'Rovník' },
      ],
    },
  ],
};
const draftSphere = { ...sphere, id: 'm2', name: 'Koncept koule', state: 'draft' };

const createdQuiz = (id: string, body: Record<string, unknown>, state = 'draft') => ({
  id,
  version: 1,
  state,
  ownerId: 'alice-sub',
  // As every answer with the key has them (the contract's `questions`), also for a test that sends no body.
  questions: [],
  ...body,
});

const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
  calls.push({ method, url, body, headers: new Headers(init?.headers) });
  const path = url.pathname;
  if (path === '/api/models' && method === 'GET')
    return json({
      elements: [sphere, draftSphere].filter(
        (m) => !url.searchParams.get('state') || m.state === url.searchParams.get('state'),
      ),
      page: 0,
      size: 50,
      total: 1,
    });
  if (path === '/api/models/m1' && modelGate) await modelGate;
  if (path === '/api/models/m1' && modelStatus !== 200) return problem(modelStatus, 'SERVICE_UNAVAILABLE');
  if (path === '/api/models/m1') return json(modelBare ? { ...sphere, otherTextures: [] } : sphere);
  if (path === '/api/models/m2' && modelGate) await modelGate;
  if (path === '/api/models/m2') return json(m2State ? { ...draftSphere, state: m2State } : draftSphere);
  if (path === '/api/chapters')
    return json({ elements: [{ id: 'c1', name: 'Dolní končetina' }], page: 0, size: 100, total: 1 });
  if (path === '/api/chapters/c1' && chapterGate) await chapterGate;
  if (path === '/api/chapters/c1' && headers) {
    const blocks = headers.map(([id, text]) => ({ id, type: 'header', data: { level: 1, text } }));
    return json({ id: 'c1', name: 'Dolní končetina', content: { blocks } });
  }
  if (path === '/api/quizzes' && method === 'POST' && replies.create) return replies.create();
  if (path === '/api/quizzes' && method === 'POST')
    return json(createdQuiz('new1', body as Record<string, unknown>), 201);
  if (path === '/api/quizzes/new1/publish') return replies.publish();
  if (path === '/api/quizzes/new1/with-answers' && gone) return problem(404, 'NOT_FOUND');
  if (path === '/api/quizzes/new1/with-answers' && readStatus) return problem(readStatus, 'INTERNAL_ERROR');
  if (path === '/api/quizzes/new1/with-answers') return json(stored ?? createdQuiz('new1', {}));
  if (path === '/api/quizzes/q1' && method === 'PUT') return replies.update();
  if (path === '/api/quizzes/new1' && method === 'PUT') return replies.update();
  if (path === '/api/quizzes/q1/publish') return replies.publish();
  if (path === '/api/quizzes/q1/with-answers' && readStatus) return problem(readStatus, 'INTERNAL_ERROR');
  if (path === '/api/quizzes/q1/with-answers')
    return stored
      ? json(calls.filter((c) => c.url.pathname === path).length > 1 && replies.reload ? replies.reload() : stored)
      : problem(404, 'NOT_FOUND');
  return problem(404, 'NOT_FOUND');
});

/** QZ-094: the subchapters of the chapter c1 as [block id, heading]; null: the chapter cannot be read. */
let headers: [string, string][] | null = null;
/** Set: reads of the chapter c1 wait for it. */
let chapterGate: Promise<void> | null = null;

/** The state the model m2 has meanwhile got elsewhere (#580). */
let m2State: string | null = null;

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-editor:${key}`, options);
const user = () => userEvent.setup();
const sent = (method: string, path: string) => calls.filter((c) => c.method === method && c.url.pathname === path);

const item = (id: string, text: string) => ({ itemId: id, text });
const storedQuiz = (questions: unknown[], over: Record<string, unknown> = {}) => ({
  id: 'q1',
  name: 'Kosti stehna',
  description: 'Popis kvízu',
  chapterId: 'c1',
  chapterName: 'Dolní končetina',
  timeLimit: 20,
  maxAttempts: null,
  showCorrectAnswers: false,
  state: 'draft',
  version: 3,
  ownerId: 'alice-sub',
  questionCount: questions.length,
  maxScore: 2,
  hasTextureQuestion: false,
  issues: [],
  questions,
  ...over,
});
const single = {
  questionId: 'k1',
  type: 'SINGLE_CHOICE',
  questionText: 'Která část se kloubí s jamkou?',
  points: 2,
  options: [item('o1', 'Hlavice'), item('o2', 'Chocholík')],
  key: { type: 'SINGLE_CHOICE', correctItemId: 'o2' },
};

beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'Alice')).restore();
  i18n = await loadI18n();
  await import('../../src/editor/QuizEditorPage');
  // Lazy chunks (dialogs, the picker, the scene) are loaded once here, so the tests' waits measure the page.
  await Promise.all([
    import('@mish/ui/dialog'),
    import('@mish/ui/select-dialog'),
    import('../../src/editor/TextureScene'),
  ]);
  vi.stubGlobal('fetch', fetchSpy);
});
beforeEach(() => {
  calls = [];
  stored = null;
  readStatus = 0;
  gone = false;
  modelStatus = 200;
  modelGate = null;
  m2State = null;
  modelBare = false;
  headers = [];
  chapterGate = null;
  window.localStorage.setItem('mish.quizzes.editorWhole', '1');
  // A store of its own: an editor of an earlier test whose save ends late keeps writing to that test's store.
  drafts.renew();
  replies = {
    update: () => json({ ...(stored as object), version: 4 }),
    publish: () => json({ id: 'new1', state: 'published', version: 2 }),
  };
});
// Nothing a test leaves behind (a mounted page, a focus state, a pending request of a test that timed out) reaches the next.
afterEach(() => {
  window.localStorage.clear();
  cleanup();
  focusManager.setFocused(undefined);
});

// The first render of the page and the first open dialog (React Aria, jsdom) cost seconds on a loaded runner: done once
// here with the hook's own timeout, never inside the first test (the lesson of M2-10 and #195).
beforeAll(async () => {
  const previous = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: 30_000 });
  try {
    calls = [];
    window.localStorage.setItem('mish.quizzes.editorWhole', '1');
    render(remote(i18n, '/quizzes/new'));
    await screen.findByRole('heading', { level: 1, name: t('create.title') });
    await user().click(screen.getByRole('button', { name: t('rows.add.option') }));
    cleanup();
    // The edit page too (another route of the lazy page, the loader, the expanded card).
    stored = storedQuiz([single]);
    render(remote(i18n, '/quizzes/q1/edit'));
    await screen.findByRole('textbox', { name: new RegExp(`^${t('basics.name')}`) });
    cleanup();
  } finally {
    configure({ asyncUtilTimeout: previous });
  }
}, 60_000);

async function openNew() {
  render(remote(i18n, '/quizzes/new'));
  await screen.findByRole('heading', { level: 1, name: t('create.title') });
}

async function openStored(
  quiz: Record<string, unknown> = storedQuiz([single]),
  open: () => unknown = () => render(remote(i18n, '/quizzes/q1/edit')),
) {
  stored = quiz;
  await open();
  await screen.findByRole('heading', { level: 1, name: t('edit.title') });
  await screen.findByRole('textbox', { name: new RegExp(`^${t('basics.name')}`) });
}

/**
 * Puts text at the end of a field in one change event. The suite is about what the form does with the text, not about
 * keystrokes (a user.type of a long sentence is dozens of awaited events: seconds on a 2-core CI runner, where it timed
 * out at 5 s); real typing stays in the one test about a refetch while the author is typing.
 */
const enter = (element: HTMLElement, text: string) =>
  fireEvent.change(element, { target: { value: `${(element as HTMLInputElement).value}${text}` } });

/** Tests that author a whole quiz (many clicks and fields) get their own limit, not the default 5 s. */
const LONG = 60_000;
/** The model picker opens a lazy dialog and lists the models from a request: up to 15 s on a loaded runner. */
const PICKER_WAIT = 15_000;

const field = (label: string) => screen.getByRole('textbox', { name: new RegExp(`^${label}`) });
/** The questions of the outline, as their rows are pressed. */
const rowItems = () => [...document.querySelectorAll<HTMLElement>('[data-outline-row] [data-outline-item]')];

/** A step of a question's menu. */
async function fromMenu(u: ReturnType<typeof user>, n: number, item: string | RegExp) {
  await u.click(screen.getByRole('button', { name: t('card.menuOf', { n }) }));
  await u.click(await screen.findByRole('menuitem', { name: item }));
}

const lastQuestion = (n: number) => within(screen.getByRole('region', { name: new RegExp(t('card.label', { n })) }));

async function addQuestion(type: string) {
  const u = user();
  await u.click(screen.getByRole('button', { name: t('questions.add.button') }));
  await u.click(await screen.findByRole('menuitem', { name: type }));
}

/**
 * The focusable box (`tabIndex=-1`) of a notice, found from its text. A focus assertion compares `activeElement` with it
 * exactly: `activeElement.contains(text)` would also hold for <body>.
 */
function noticeBox(text: HTMLElement): HTMLElement {
  const box = text.closest<HTMLElement>('[tabindex="-1"]');
  if (!box) throw new Error(`no focusable notice around "${text.textContent}"`);
  return box;
}

/**
 * The browser's focus fixup, which jsdom lacks: a focused button that becomes disabled (a save in progress) loses the
 * focus to <body>. The conflict dialog then opens with nothing to give the focus back to (#438).
 */
function focusFixup() {
  const observer = new MutationObserver(() => {
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && active.matches(':disabled')) active.blur();
  });
  observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['disabled'] });
  return () => observer.disconnect();
}
let undo: (() => void) | undefined;
afterEach(() => {
  undo?.();
  undo = undefined;
});

/** The findings are listed only when asked (CH-059). */
const openList = async () => user().click(await screen.findByRole('button', { name: t('check.list') }));

describe('creating a quiz (#90)', () => {
  it('#651: marks the description as required, as the name, for a screen reader too', async () => {
    await openNew();
    for (const label of [t('basics.name'), t('basics.description')]) {
      const input = field(label) as HTMLInputElement | HTMLTextAreaElement;
      expect(input.required || input.getAttribute('aria-required') === 'true').toBe(true);
      expect(document.querySelector(`label[for="${input.id}"]`)?.textContent).toBe(`${label}*`);
    }
  });

  it('opened by "Spojit s kapitolou": the keyboard is on the chapter field', async () => {
    stored = storedQuiz([single], { chapterId: null, chapterName: null });
    const entry = { pathname: '/quizzes/q1/edit', state: { field: '/chapterId' } };
    const Linked = ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={[entry]}>{children}</MemoryRouter>
    );
    render(remote(i18n, entry.pathname, undefined, Linked));
    await screen.findByRole('heading', { level: 1, name: t('edit.title') });
    await waitFor(() => expect(document.activeElement?.textContent).toBe(t('basics.chapterNone')));
  });

  it('QZ-071: opened from a refused publish, one question at a time: its question is shown and focused', async () => {
    window.localStorage.setItem('mish.quizzes.editorWhole', '0');
    stored = storedQuiz([single, { ...single, questionId: 'k2', questionText: '' }]);
    const entry = { pathname: '/quizzes/q1/edit', state: { field: '/questions/1/questionText' } };
    const Linked = ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={[entry]}>{children}</MemoryRouter>
    );
    render(remote(i18n, entry.pathname, undefined, Linked));
    await screen.findByRole('heading', { level: 1, name: t('edit.title') });
    await waitFor(() => expect(document.activeElement?.closest('[data-question]')).toBeTruthy());
    expect(document.activeElement?.tagName).toBe('TEXTAREA');
    expect((document.activeElement as HTMLTextAreaElement).value).toBe('');
  });

  const openForArea = async (modelId: string) => {
    stored = storedQuiz([
      {
        questionId: 'k9',
        type: 'TEXTURE_CLICK',
        questionText: 'Kde?',
        points: 1,
        modelId,
        textureId: 't1',
        key: { type: 'TEXTURE_CLICK', areaId: '' },
      },
    ]);
    const entry = { pathname: '/quizzes/q1/edit', state: { field: '/questions/0/key/areaId' } };
    const Linked = ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={[entry]}>{children}</MemoryRouter>
    );
    render(remote(i18n, entry.pathname, undefined, Linked));
    await screen.findByRole('heading', { level: 1, name: t('edit.title') });
    return screen.findByRole<HTMLInputElement>('combobox', { name: t('texture.area') });
  };
  const holdModel = () => {
    let answer!: () => void;
    modelGate = new Promise<void>((resolve) => (answer = resolve));
    return () => act(async () => answer());
  };
  /** Past the task in which the arrival moves the keyboard. */
  const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

  it('QZ-071: opened for a missing area, the keyboard is on the list of areas once the model has come', async () => {
    const answer = holdModel();
    const areas = await openForArea('m1');
    await settled();
    expect(areas.disabled).toBe(true);
    expect(document.activeElement).not.toBe(areas);
    await answer();
    await waitFor(() => expect(document.activeElement).toBe(areas));
  });

  it('QZ-071: a model that comes late leaves the keyboard where the author types', async () => {
    const answer = holdModel();
    const areas = await openForArea('m1');
    const name = field(t('basics.name'));
    act(() => name.focus());
    await answer();
    await waitFor(() => expect(areas.disabled).toBe(false));
    await settled();
    expect(document.activeElement).toBe(name);
  });

  it('QZ-071: the arrival happens once: another model chosen later does not bring the keyboard back', async () => {
    const areas = await openForArea('m2');
    await waitFor(() => expect(document.activeElement).toBe(areas));
    const u = user();
    const answer = holdModel();
    await u.click(screen.getByRole('button', { name: t('texture.changeOf', { name: 'Koncept koule', n: 1 }) }));
    const dialog = await screen.findByRole('dialog');
    await u.click(await within(dialog).findByRole('button', { name: 'Ukázková koule' }, { timeout: PICKER_WAIT }));
    await u.click(within(dialog).getByRole('button', { name: t('picker.confirm') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const name = field(t('basics.name'));
    act(() => name.focus());
    await answer();
    await settled();
    expect(document.activeElement).toBe(name);
  });

  it('a published quiz whose chapter is taken away says who will see it once saved', async () => {
    await openStored(storedQuiz([single], { state: 'published' }));
    const save = screen.getByRole('button', { name: t('bar.savePublished') });
    expect(save.getAttribute('aria-describedby')).toBeNull();
    const u = user();
    await u.click(screen.getByRole('button', { name: new RegExp(`^${t('basics.chapter')}`) }));
    const picker = await screen.findByRole('dialog', { name: t('chapterPicker.title') });
    await u.click(await within(picker).findByRole('button', { name: t('basics.chapterNone') }));
    await u.click(within(picker).getByRole('button', { name: t('chapterPicker.confirm') }));
    const said = await screen.findByText(t('bar.whoSeesSaved.everybody'));
    expect(save.getAttribute('aria-describedby')).toBe(said.id);
  });

  it('says beside "Publikovat" who will see the quiz; the offered step focuses the chapter field', async () => {
    await openNew();
    const button = screen.getByRole('button', { name: t('bar.publish') });
    const said = document.getElementById(button.getAttribute('aria-describedby')!)!;
    expect(said.textContent).toContain(t('bar.whoSees.everybody'));
    await user().click(screen.getByRole('button', { name: t('bar.whoSees.join') }));
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-labelledby')).toContain(document.activeElement?.id),
    );
    expect(document.activeElement?.textContent).toBe(t('basics.chapterNone'));
  });

  it('a quiz of a chapter says that the readers of the chapter will see it; a published one says nothing', async () => {
    await openStored(storedQuiz([single], { chapterId: 'c1', chapterName: 'Kosti' }));
    expect(screen.getByText(t('bar.whoSees.chapter'))).toBeTruthy();
    cleanup();
    await openStored(storedQuiz([single], { state: 'published' }));
    expect(screen.queryByText(t('bar.whoSees.everybody'))).toBeNull();
  });

  it(
    'QZ-001, QZ-003, R40: name, description, one question with its key; saved as a draft with one Idempotency-Key',
    async () => {
      await openNew();
      const u = user();
      enter(field(t('basics.name')), 'Kosti stehna');
      enter(field(t('basics.description')), 'Ověří orientaci.');
      enter(screen.getByRole('textbox', { name: t('card.text') }), 'Která část se kloubí s jamkou?');
      enter(screen.getByRole('textbox', { name: t('choice.option', { n: 1 }) }), 'Hlavice');
      enter(screen.getByRole('textbox', { name: t('choice.option', { n: 2 }) }), 'Chocholík');
      await u.click(screen.getByRole('radio', { name: t('choice.correctSingle', { n: 1 }) }));
      await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));

      await waitFor(() => expect(sent('POST', '/api/quizzes')).toHaveLength(1));
      const post = sent('POST', '/api/quizzes')[0]!;
      expect(post.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
      const body = post.body as { questions: { options: { itemId: string }[]; key: { correctItemId: string } }[] };
      expect(post.body).toMatchObject({
        name: 'Kosti stehna',
        description: 'Ověří orientaci.',
        chapterId: null,
        timeLimit: 0,
        maxAttempts: null,
        showCorrectAnswers: false,
      });
      expect(body.questions[0]!.key.correctItemId).toBe(body.questions[0]!.options[0]!.itemId);
      expect(sent('POST', '/api/quizzes/new1/publish')).toHaveLength(0);
      await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
    },
    LONG,
  );

  it('#58: a quiz with errors cannot be saved or published: nothing is sent, the alert lists what to fix', async () => {
    await openNew();
    const u = user();
    await u.click(screen.getByRole('button', { name: t('bar.publish') }));
    expect(await screen.findByText(t('blocked.titlePublish'))).toBeTruthy();
    expect(sent('POST', '/api/quizzes')).toHaveLength(0);
    // The alert takes the focus first (keyboard and screen-reader users land on what to fix).
    await waitFor(() => expect(document.activeElement?.getAttribute('tabindex')).toBe('-1'));
    // Kontrola lists the same findings; the first one is the name and "Přejít" takes the keyboard to its field.
    await openList();
    const links = screen.getAllByRole('button', { name: t('check.goTo') });
    await u.click(links[0]!);
    expect(document.activeElement).toBe(field(t('basics.name')));
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    expect(await screen.findByText(t('blocked.titleSave'))).toBeTruthy();
    expect(sent('POST', '/api/quizzes')).toHaveLength(0);
  });

  it('#660: the reasons stand in the save bar as links to their fields', async () => {
    await openNew();
    const u = user();
    await u.click(screen.getByRole('button', { name: t('bar.publish') }));
    const bar = screen.getByRole('region', { name: t('bar.label') });
    expect(await within(bar).findByText(t('blocked.titlePublish'))).toBeTruthy();
    const links = within(bar).getAllByRole('link');
    expect(links.length).toBeGreaterThan(1);
    // The second reason is the description: its link leads there, and the address does not change.
    const before = currentLocation();
    await u.click(links[1]!);
    expect(document.activeElement).toBe(field(t('basics.description')));
    expect(currentLocation()).toBe(before);
  });

  it('#1021: the pass limit starts at 60, says its points, is checked as 1–100 and is sent', async () => {
    await openNew();
    const u = user();
    const limit = field(t('basics.passPercent')) as HTMLInputElement;
    expect(limit.value).toBe('60');
    const points = field(t('card.points'));
    fireEvent.change(points, { target: { value: '10' } });
    const hint = (percent: string, needed: number) => t('basics.passPoints', { percent, points: needed, max: 10 });
    expect(screen.getByText(hint('60 %', 6))).toBeTruthy();
    fireEvent.change(limit, { target: { value: '75' } });
    expect(screen.getByText(hint('75 %', 8))).toBeTruthy();
    for (const bad of ['0', '101', '59.5', '']) {
      fireEvent.change(limit, { target: { value: bad } });
      await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
      const message = t('findings.QUIZ_PASS_PERCENT_INVALID', { min: 1, max: 100 });
      await waitFor(() => expect(limit.getAttribute('aria-invalid')).toBe('true'));
      const described = limit.getAttribute('aria-describedby')!.split(' ');
      expect(described.some((id) => document.getElementById(id)?.textContent?.includes(message))).toBe(true);
    }
    expect(sent('POST', '/api/quizzes')).toHaveLength(0);
    // A quiz that does not exist yet has no attempts to speak of.
    expect(screen.queryByText(t('basics.passAttempts'))).toBeNull();
  });

  it('#1021: changing the limit of a stored quiz says that started attempts keep theirs, results or none', async () => {
    stored = storedQuiz([single], { passPercent: 80 });
    render(remote(i18n, '/quizzes/q1/edit'));
    await screen.findByRole('textbox', { name: new RegExp(`^${t('basics.name')}`) });
    const limit = field(t('basics.passPercent')) as HTMLInputElement;
    expect(limit.value).toBe('80');
    expect(screen.queryByText(t('basics.passAttempts'))).toBeNull();
    fireEvent.change(limit, { target: { value: '90' } });
    expect(await screen.findByText(t('basics.passAttempts'))).toBeTruthy();
    await user().click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(1));
    expect(sent('PUT', '/api/quizzes/q1')[0]!.body).toMatchObject({ passPercent: 90 });
  });

  it('#1058: a date is off until ticked, needs a day, and is sent as the instant with the choice to close', async () => {
    stored = storedQuiz([single]);
    render(remote(i18n, '/quizzes/q1/edit'));
    await screen.findByRole('textbox', { name: new RegExp(`^${t('basics.name')}`) });
    const u = user();
    expect(screen.queryByLabelText(new RegExp(`^${t('basics.due.day')}\\*?$`))).toBeNull();
    await u.click(screen.getByRole('checkbox', { name: t('basics.due.label') }));
    const day = screen.getByLabelText(new RegExp(`^${t('basics.due.day')}\\*?$`));
    expect((screen.getByLabelText(new RegExp(`^${t('basics.due.time')}\\*?$`)) as HTMLInputElement).value).toBe(
      '23:59',
    );
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    expect(await screen.findAllByText(t('findings.QUIZ_DUE_INVALID'))).not.toHaveLength(0);
    expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(0);
    fireEvent.change(day, { target: { value: '2020-01-15' } });
    expect(screen.getByText(t('basics.due.past'))).toBeTruthy();
    await u.click(screen.getByRole('checkbox', { name: t('basics.due.close') }));
    expect(screen.getByText(t('basics.due.pastClosing'))).toBeTruthy();
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(1));
    expect(sent('PUT', '/api/quizzes/q1')[0]!.body).toMatchObject({
      dueAt: new Date('2020-01-15T23:59').toISOString(),
      closeAfterDue: true,
    });
  });

  it('#1058: what is wrong with a date is said at the field that has it, and the keyboard goes there', async () => {
    stored = storedQuiz([single]);
    render(remote(i18n, '/quizzes/q1/edit'));
    await screen.findByRole('textbox', { name: new RegExp(`^${t('basics.name')}`) });
    const u = user();
    await u.click(screen.getByRole('checkbox', { name: t('basics.due.label') }));
    const day = screen.getByLabelText(new RegExp(`^${t('basics.due.day')}\\*?$`));
    const time = screen.getByLabelText(new RegExp(`^${t('basics.due.time')}\\*?$`));
    fireEvent.change(day, { target: { value: '2027-01-15' } });
    fireEvent.change(time, { target: { value: '' } });
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    // A save that cannot go says why; the link of the finding takes the keyboard to the field.
    await screen.findByText(t('blocked.titleSave'));
    await openList();
    await u.click(screen.getByRole('button', { name: t('check.goTo') }));
    await waitFor(() => expect(document.activeElement).toBe(time));
    expect(time.getAttribute('aria-invalid')).toBe('true');
    expect(day.getAttribute('aria-invalid')).not.toBe('true');
    expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(0);
  });

  it('M3-12 (DEVCR-M3-8 N2, N3): a number over the limit stays visible and is flagged, not cut to a valid one; the question text is multi-line', async () => {
    await openNew();
    const u = user();
    const points = field(t('card.points')) as HTMLInputElement;
    // maxLength 3 used to cut a pasted "1000" to a valid "100" without a word; the field now keeps all four digits.
    expect(Number(points.getAttribute('maxlength'))).toBeGreaterThanOrEqual(4);
    for (const label of [t('basics.timeLimit'), t('basics.maxAttempts')]) {
      const input = screen.getByRole('textbox', {
        name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
      });
      expect(Number(input.getAttribute('maxlength'))).toBeGreaterThanOrEqual(4);
    }
    fireEvent.change(points, { target: { value: '1000' } });
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    expect(await screen.findByText(t('blocked.titleSave'))).toBeTruthy();
    await waitFor(() => expect(field(t('card.points')).getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByRole('textbox', { name: t('card.text') }).tagName).toBe('TEXTAREA');
  });

  it(
    'every type: single, multiple, open, matching, ordering and texture are authored and sent with their keys',
    async () => {
      await openNew();
      const u = user();
      enter(field(t('basics.name')), 'Všechny typy');
      enter(field(t('basics.description')), 'Popis');

      // 1: single choice
      enter(screen.getByRole('textbox', { name: t('card.text') }), 'Jedna?');
      enter(screen.getByRole('textbox', { name: t('choice.option', { n: 1 }) }), 'A');
      enter(screen.getByRole('textbox', { name: t('choice.option', { n: 2 }) }), 'B');
      await u.click(screen.getByRole('radio', { name: t('choice.correctSingle', { n: 2 }) }));

      // 2: multiple choice
      await addQuestion(t('questions.types.MULTIPLE_CHOICE'));
      let q = lastQuestion(2);
      enter(q.getByRole('textbox', { name: t('card.text') }), 'Více?');
      enter(q.getByRole('textbox', { name: t('choice.option', { n: 1 }) }), 'X');
      enter(q.getByRole('textbox', { name: t('choice.option', { n: 2 }) }), 'Y');
      await u.click(q.getByRole('checkbox', { name: t('choice.correctMultiple', { n: 1 }) }));
      await u.click(q.getByRole('checkbox', { name: t('choice.correctMultiple', { n: 2 }) }));

      // 3: open text (R40: exact match starts off)
      await addQuestion(t('questions.types.OPEN_TEXT'));
      q = lastQuestion(3);
      expect(
        (q.getByRole('checkbox', { name: new RegExp(t('open.exact').slice(0, 12)) }) as HTMLInputElement).checked,
      ).toBe(false);
      const diacritics = q.getByRole<HTMLInputElement>('checkbox', { name: new RegExp(t('open.diacritics')) });
      expect(diacritics.checked).toBe(false);
      await u.click(diacritics);
      expect(diacritics.checked).toBe(true);
      enter(q.getByRole('textbox', { name: t('card.text') }), 'Jak latinsky?');
      enter(q.getByRole('textbox', { name: t('open.answer', { n: 1 }) }), 'linea aspera');
      await u.click(q.getByRole('button', { name: t('rows.add.answer') }));
      enter(q.getByRole('textbox', { name: t('open.answer', { n: 2 }) }), 'drsná čára');
      await u.click(q.getByRole('checkbox', { name: new RegExp(t('open.exact').slice(0, 12)) }));

      // 4: matching, rows of pairs
      await addQuestion(t('questions.types.MATCHING'));
      q = lastQuestion(4);
      enter(q.getByRole('textbox', { name: t('card.text') }), 'Přiřaďte.');
      enter(q.getByRole('textbox', { name: t('matching.left', { n: 1 }) }), 'L1');
      enter(q.getByRole('textbox', { name: t('matching.right', { n: 1 }) }), 'R1');
      enter(q.getByRole('textbox', { name: t('matching.left', { n: 2 }) }), 'L2');
      enter(q.getByRole('textbox', { name: t('matching.right', { n: 2 }) }), 'R2');

      // 5: ordering, the third item moved up with the keyboard-reachable button
      await addQuestion(t('questions.types.ORDERING'));
      q = lastQuestion(5);
      enter(q.getByRole('textbox', { name: t('card.text') }), 'Seřaďte.');
      enter(q.getByRole('textbox', { name: t('ordering.item', { n: 1 }) }), 'první');
      enter(q.getByRole('textbox', { name: t('ordering.item', { n: 2 }) }), 'druhé');
      await u.click(q.getByRole('button', { name: t('rows.add.item') }));
      enter(q.getByRole('textbox', { name: t('ordering.item', { n: 3 }) }), 'třetí');
      await u.click(q.getByRole('button', { name: t('rows.up.item', { n: 3 }) }));

      // 6: texture: model from the published ones, the area chosen from the list
      await addQuestion(t('questions.types.TEXTURE_CLICK'));
      q = lastQuestion(6);
      enter(q.getByRole('textbox', { name: t('card.text') }), 'Označte rovník.');
      await u.click(q.getByRole('button', { name: t('texture.chooseOf', { n: 6 }) }));
      // The picker is a lazy dialog over a fetched list: its own wait, not the default 1 s (GitHub runner, #209).
      const dialog = await screen.findByRole('dialog', {}, { timeout: PICKER_WAIT });
      await u.click(await within(dialog).findByRole('button', { name: 'Ukázková koule' }, { timeout: PICKER_WAIT }));
      await u.click(within(dialog).getByRole('button', { name: t('picker.confirm') }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      // The picker offered only published models.
      expect(sent('GET', '/api/models').every((c) => c.url.searchParams.get('state') === 'published')).toBe(true);
      await user().click(await lastQuestion(6).findByRole('option', { name: 'Rovník' }));

      expect(screen.getByText(t('check.summary', { errors: 0, warnings: 0 }))).toBeTruthy();
      await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
      await waitFor(() => expect(sent('POST', '/api/quizzes')).toHaveLength(1));
      const { questions } = sent('POST', '/api/quizzes')[0]!.body as {
        questions: Record<string, unknown>[];
      };
      const ids = (list: unknown) => (list as { itemId: string }[]).map((i) => i.itemId);
      expect(questions.map((x) => x['type'])).toEqual([
        'SINGLE_CHOICE',
        'MULTIPLE_CHOICE',
        'OPEN_TEXT',
        'MATCHING',
        'ORDERING',
        'TEXTURE_CLICK',
      ]);
      expect(questions[0]!['key']).toMatchObject({ correctItemId: ids(questions[0]!['options'])[1] });
      expect(questions[1]!['key']).toMatchObject({ correctItemIds: ids(questions[1]!['options']) });
      expect(questions[2]!['requireDiacritics']).toBe(true);
      expect(questions[2]!['key']).toEqual({
        type: 'OPEN_TEXT',
        acceptableAnswers: ['linea aspera', 'drsná čára'],
        exactMatch: true,
      });
      const left = ids(questions[3]!['leftItems']);
      const right = ids(questions[3]!['rightItems']);
      expect(questions[3]!['key']).toEqual({
        type: 'MATCHING',
        correctMatches: { [left[0]!]: right[0], [left[1]!]: right[1] },
      });
      const order = questions[4]!['items'] as { itemId: string; text: string }[];
      expect(order.map((i) => i.text)).toEqual(['první', 'třetí', 'druhé']);
      expect(questions[4]!['key']).toEqual({ type: 'ORDERING', correctOrder: order.map((i) => i.itemId) });
      expect(questions[5]).toMatchObject({
        modelId: 'm1',
        textureId: 't1',
        key: { type: 'TEXTURE_CLICK', areaId: 'a-rovnik' },
      });
    },
    LONG,
  );

  it('keyboard-only: moving an ordering item keeps the focus on the button that moved it, and the move is announced', async () => {
    await openNew();
    const u = user();
    await addQuestion(t('questions.types.ORDERING'));
    const q = lastQuestion(2);
    await u.click(q.getByRole('button', { name: t('rows.add.item') }));
    const down = q.getByRole('button', { name: t('rows.down.item', { n: 1 }) });
    act(() => down.focus());
    await u.keyboard('{Enter}');
    expect(document.activeElement).toBe(q.getByRole('button', { name: t('rows.down.item', { n: 2 }) }));
    await u.keyboard('{Enter}');
    // The second row is now last: its "down" is disabled, so the focus goes to its "up" button, not to the page.
    expect(document.activeElement).toBe(q.getByRole('button', { name: t('rows.up.item', { n: 3 }) }));
    expect(screen.getByText(t('announce.rowMoved', { n: 3, total: 3 }))).toBeTruthy();
  });

  it('adding a question focuses it, removing one focuses its neighbour', async () => {
    await openNew();
    const u = user();
    await addQuestion(t('questions.types.OPEN_TEXT'));
    expect(document.activeElement?.textContent).toContain(t('card.label', { n: 2 }));
    await fromMenu(u, 2, t('card.remove'));
    expect(document.activeElement?.textContent).toContain(t('card.label', { n: 1 }));
    expect(screen.getAllByText(`${t('announce.removed', { n: 2 })} ${t('announce.wayBack')}`).length).toBeGreaterThan(
      0,
    );
  });

  it('a question moves from its menu and with Alt+arrows, and keeps the keyboard', async () => {
    await openNew();
    const u = user();
    await addQuestion(t('questions.types.OPEN_TEXT'));
    const card = (n: number) => screen.getByRole('region', { name: new RegExp(t('card.label', { n })) });
    const menu = (n: number) => screen.getByRole('button', { name: t('card.menuOf', { n }) });
    await fromMenu(u, 2, new RegExp(t('card.up')));
    await waitFor(() => expect(document.activeElement).toBe(menu(1)));
    expect(within(card(1)).getByText(t('questions.types.OPEN_TEXT'))).toBeTruthy();
    await u.keyboard('{Alt>}{ArrowDown}{/Alt}');
    expect(within(card(2)).getByText(t('questions.types.OPEN_TEXT'))).toBeTruthy();
    expect(document.activeElement).toBe(menu(2));
    // From a field the keys move nothing.
    await u.click(within(card(2)).getByRole('textbox', { name: t('card.text') }));
    await u.keyboard('{Alt>}{ArrowUp}{/Alt}');
    expect(within(card(2)).getByText(t('questions.types.OPEN_TEXT'))).toBeTruthy();
  });

  it('a move and a deletion can be taken back, the question with what it held', async () => {
    await openNew();
    const u = user();
    enter(lastQuestion(1).getByRole('textbox', { name: t('card.text') }), 'První?');
    await addQuestion(t('questions.types.OPEN_TEXT'));
    enter(lastQuestion(2).getByRole('textbox', { name: t('card.text') }), 'Druhá?');
    const texts = () => screen.queryAllByRole<HTMLTextAreaElement>('textbox', { name: t('card.text') });
    const undo = () => screen.getByRole('button', { name: t('questions.undo') });
    await fromMenu(u, 2, new RegExp(t('card.up')));
    await waitFor(() => expect(texts().map((e) => e.value)).toEqual(['Druhá?', 'První?']));
    await u.click(undo());
    expect(texts().map((e) => e.value)).toEqual(['První?', 'Druhá?']);
    // The way back stands at the row of the outline, where the keyboard stays.
    expect(document.activeElement).toBe(rowItems()[1]);
    await fromMenu(u, 1, t('card.remove'));
    await waitFor(() => expect(texts()).toHaveLength(1));
    await u.click(undo());
    expect(texts().map((e) => e.value)).toEqual(['První?', 'Druhá?']);
    expect(document.activeElement).toBe(rowItems()[0]);
    expect(screen.getByText(t('announce.restored', { n: 1 }))).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('questions.undo') })).toBeNull();
  });

  it('a dragged question is the one dropped, whatever becomes of the places meanwhile', async () => {
    await openNew();
    const u = user();
    const texts = () => screen.queryAllByRole<HTMLTextAreaElement>('textbox', { name: t('card.text') });
    for (const [i, text] of ['První?', 'Druhá?', 'Třetí?'].entries()) {
      if (i > 0) await addQuestion(t('questions.types.OPEN_TEXT'));
      enter(lastQuestion(i + 1).getByRole('textbox', { name: t('card.text') }), text);
    }
    const cards = () => [...document.querySelectorAll<HTMLElement>('[data-outline-row]')];
    const boxes = () =>
      cards().forEach((card, i) => {
        card.getBoundingClientRect = () => new DOMRect(0, 100 + i * 50, 200, 40);
      });
    boxes();
    const grip = cards()[1]!.querySelector('[data-drag-handle]')!;
    fireEvent.pointerDown(grip, { button: 0, pointerId: 7, clientY: 170 });
    fireEvent.pointerMove(window, { pointerId: 7, buttons: 1, clientY: 400 });
    await fromMenu(u, 1, t('card.remove'));
    await waitFor(() => expect(texts()).toHaveLength(2));
    boxes();
    fireEvent.pointerUp(window, { pointerId: 7 });
    await waitFor(() => expect(texts().map((e) => e.value)).toEqual(['Třetí?', 'Druhá?']));
  });
});

describe('models and publishing (R43, #46)', () => {
  it('#994: another model clears the correct area and says so', async () => {
    await openStored(
      storedQuiz([
        {
          questionId: 'k9',
          type: 'TEXTURE_CLICK',
          questionText: 'Kde?',
          points: 1,
          modelId: 'm2',
          textureId: 't1',
          key: { type: 'TEXTURE_CLICK', areaId: 'a-pol' },
        },
      ]),
    );
    const u = user();
    await u.click(await screen.findByRole('button', { name: /změnit model: otázka 1/ }));
    const dialog = await screen.findByRole('dialog', {}, { timeout: PICKER_WAIT });
    await u.click(await within(dialog).findByRole('button', { name: 'Ukázková koule' }));
    await u.click(within(dialog).getByRole('button', { name: t('picker.confirm') }));
    // On the card, and once for a screen reader.
    await waitFor(() => expect(screen.getAllByText(t('texture.areaCleared'))).toHaveLength(2));
  });

  async function textureQuiz() {
    await openNew();
    const u = user();
    enter(field(t('basics.name')), 'Textura');
    enter(field(t('basics.description')), 'Popis');
    await fromMenu(u, 1, t('card.remove'));
    await addQuestion(t('questions.types.TEXTURE_CLICK'));
    const q = lastQuestion(1);
    enter(q.getByRole('textbox', { name: t('card.text') }), 'Označte rovník.');
    await u.click(q.getByRole('button', { name: t('texture.chooseOf', { n: 1 }) }));
    // The picker is a lazy dialog over a fetched list: its own wait, not the default 1 s (GitHub runner, #209).
    const dialog = await screen.findByRole('dialog', {}, { timeout: PICKER_WAIT });
    return { u, dialog };
  }

  it(
    'R43: a quiz with a model in draft cannot be published, but its draft can be saved; the finding sits at the question',
    async () => {
      // The picker lists published models only, so a model that became a draft later is simulated by a stored quiz.
      stored = storedQuiz([
        {
          questionId: 'k9',
          type: 'TEXTURE_CLICK',
          questionText: 'Kde?',
          points: 1,
          modelId: 'm2',
          textureId: 't1',
          key: { type: 'TEXTURE_CLICK', areaId: 'a-pol' },
        },
      ]);
      render(remote(i18n, '/quizzes/q1/edit'));
      await screen.findByRole('textbox', { name: new RegExp(`^${t('basics.name')}`) });
      const u = user();
      await openList();
      await waitFor(() =>
        expect(
          screen.getAllByText(new RegExp(t('findings.MODEL_NOT_PUBLISHED', { question: 1 }).slice(0, 30))).length,
        ).toBeGreaterThan(0),
      );
      await u.click(screen.getByRole('button', { name: t('bar.publish') }));
      expect(await screen.findByText(t('blocked.titlePublish'))).toBeTruthy();
      expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(0);
      expect(sent('POST', '/api/quizzes/q1/publish')).toHaveLength(0);
      // The card of the question opened and the model's line shows the sentence.
      expect(
        within(screen.getByRole('region', { name: new RegExp(t('card.label', { n: 1 })) })).getByText(
          t('texture.draftModel'),
        ),
      ).toBeTruthy();
      await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
      await waitFor(() => expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(1));
    },
    LONG,
  );

  it(
    'the picker offers published models and a chosen area from the model (a click on it) is the key',
    async () => {
      const { u, dialog } = await textureQuiz();
      await u.click(await within(dialog).findByRole('button', { name: 'Ukázková koule' }, { timeout: PICKER_WAIT }));
      await u.click(within(dialog).getByRole('button', { name: t('picker.confirm') }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      // One texture with areas: taken at once. The scene (stand-in) is shown on request and a click on it picks the area.
      // The scene opened by itself with the model. One press hides it and one shows it again (#994): no menu, whose
      // code the edit route with its scene has no room for; the model's control opens the picker at once.
      const control = screen.getByRole('button', { name: t('texture.changeOf', { name: 'Ukázková koule', n: 1 }) });
      expect(control.getAttribute('aria-haspopup')).toBe('dialog');
      await u.click(screen.getByRole('button', { name: t('texture.hideScene') }));
      expect(screen.queryByRole('button', { name: 'scene-click-green' })).toBeNull();
      const show = screen.getByRole('button', { name: t('texture.showScene') });
      expect(document.activeElement).toBe(show);
      await u.click(show);
      expect(screen.queryByRole('menu')).toBeNull();
      await u.click(await screen.findByRole('button', { name: 'scene-click-green' }));
      expect(screen.getByRole('option', { name: 'Rovník' }).getAttribute('aria-selected')).toBe('true');
      // PV-7 (QZ-048): the scene picks by colour, but the saved key names the area by its stable id, never the colour.
      await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
      await waitFor(() => expect(sent('POST', '/api/quizzes')).toHaveLength(1));
      const { questions } = sent('POST', '/api/quizzes')[0]!.body as { questions: Record<string, unknown>[] };
      expect(questions[0]).toMatchObject({ textureId: 't1', key: { type: 'TEXTURE_CLICK', areaId: 'a-rovnik' } });
      expect(JSON.stringify(questions[0])).not.toMatch(/#00ff00/i);
    },
    LONG,
  );
});

describe('editing a stored quiz', () => {
  it('#1045: a hint that holds an accepted answer is said in Kontrola without opening the list, and leads there', async () => {
    const open = {
      questionId: 'k2',
      type: 'OPEN_TEXT',
      questionText: 'Kost?',
      points: 1,
      placeholder: 'např. femur',
      key: { type: 'OPEN_TEXT', acceptableAnswers: ['femur'], exactMatch: false },
    };
    await openStored(storedQuiz([open]));
    expect(screen.getByText(t('check.hintHasAnswer', { n: 1 }))).toBeTruthy();
    expect(screen.getByText(t('check.summary', { errors: 0, warnings: 0 }))).toBeTruthy();
    await user().click(screen.getByRole('button', { name: t('check.goTo') }));
    await waitFor(() => expect(document.activeElement).toBe(field(t('open.placeholder'))));
  });

  it('QZ-033: the quiz comes with its key, saving sends the version and the stored ids, and goes to the quiz', async () => {
    await openStored();
    const u = user();
    expect(screen.getByText(t('bar.state.draft'))).toBeTruthy();
    expect((screen.getByRole('radio', { name: t('choice.correctSingle', { n: 2 }) }) as HTMLInputElement).checked).toBe(
      true,
    );
    enter(field(t('basics.name')), ' 2');
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(1));
    expect(sent('PUT', '/api/quizzes/q1')[0]!.body).toMatchObject({
      name: 'Kosti stehna 2',
      version: 3,
      chapterId: 'c1',
      questions: [
        { questionId: 'k1', options: [item('o1', 'Hlavice'), item('o2', 'Chocholík')], key: { correctItemId: 'o2' } },
      ],
    });
    await waitFor(() => expect(showToast).toHaveBeenLastCalledWith({ tone: 'success', title: t('toast.saved') }));
    expect(currentLocation()).toBe('/quizzes/q1/edit');
  });

  it('a published quiz is saved as published ("Uložit změny"): no publish call, no draft button', async () => {
    await openStored(storedQuiz([single], { state: 'published' }));
    const u = user();
    expect(screen.queryByRole('button', { name: t('bar.saveDraft') })).toBeNull();
    enter(field(t('basics.name')), '!');
    await u.click(screen.getByRole('button', { name: t('bar.savePublished') }));
    await waitFor(() => expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(1));
    expect(sent('POST', '/api/quizzes/q1/publish')).toHaveLength(0);
  });

  it.each([false, true])('#559: after a save (conflict: %s) the detail’s old copy is gone', async (conflict) => {
    const queryClient = testQueryClient();
    const keys = [['/api/quizzes/q1'], ['/api/quizzes/q1/summary'], ['/api/quizzes', { page: 0 }]];
    if (conflict) replies.update = () => problem(409, 'VERSION_CONFLICT');
    stored = storedQuiz([single]);
    render(remote(i18n, '/quizzes/q1/edit', queryClient));
    await screen.findByRole('textbox', { name: new RegExp(`^${t('basics.name')}`) });
    for (const key of keys) queryClient.setQueryData(key, storedQuiz([single]));
    enter(field(t('basics.name')), ' 2');
    await user().click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    await waitFor(() => expect(keys.filter((key) => queryClient.getQueryData(key))).toEqual([]));
  });

  it('QZ-033: a version conflict (409) asks, and "Načíst aktuální verzi" starts again from the server\'s quiz', async () => {
    const params = { savedByName: 'Dana' };
    replies.update = () =>
      json({ type: 'about:blank', title: 'x', status: 409, code: 'VERSION_CONFLICT', params }, 409);
    replies.reload = () => storedQuiz([single], { name: 'Přejmenoval někdo jiný', version: 4 });
    await openStored();
    const u = user();
    enter(field(t('basics.name')), ' moje');
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    expect(within(dialog).getByText(t('conflict.text', { who: 'named', name: 'Dana' }))).toBeTruthy();
    await u.click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
    await waitFor(() => expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Přejmenoval někdo jiný'));
    expect(sent('GET', '/api/quizzes/q1/with-answers')).toHaveLength(2);
  });

  it('#432: after "Načíst aktuální verzi" the restarted editor gives the focus to "Načtena aktuální verze", not to <body>', async () => {
    replies.update = () => problem(409, 'VERSION_CONFLICT');
    replies.reload = () => storedQuiz([single], { name: 'Přejmenoval někdo jiný', version: 4 });
    await openStored();
    const u = user();
    enter(field(t('basics.name')), ' moje');
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    within(dialog)
      .getByRole('button', { name: t('conflict.reload') })
      .focus();
    await u.keyboard('{Enter}');
    await waitFor(() => expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Přejmenoval někdo jiný'));
    const notice = await screen.findByText(t('reloaded.title'));
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(noticeBox(notice));
    expect(screen.getByText(t('reloaded.text'))).toBeTruthy();
    // Focused, so not an alert as well (read once).
    expect(notice.closest('[role="alert"]')).toBeNull();
  });

  it('#432: a refused publish after the reload shows and focuses only its own notice, not "Načtena aktuální verze"', async () => {
    let updates = 0;
    replies.update = () =>
      ++updates === 1 ? problem(409, 'VERSION_CONFLICT') : json(storedQuiz([single], { name: 'Nový', version: 5 }));
    replies.reload = () => storedQuiz([single], { name: 'Přejmenoval někdo jiný', version: 4 });
    replies.publish = () =>
      problem(422, 'MODEL_NOT_PUBLISHED', [{ pointer: '/questions/0/options/0/text', code: 'OPTION_TEXT_EMPTY' }]);
    await openStored();
    const u = user();
    enter(field(t('basics.name')), ' moje');
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    await u.click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
    expect(await screen.findByText(t('reloaded.title'))).toBeTruthy();
    await u.click(screen.getByRole('button', { name: t('bar.publish') }));
    const notice = await screen.findByText(t('publishFailed.title'));
    await waitFor(() => expect(document.activeElement).toBe(noticeBox(notice)));
    expect(screen.queryByText(t('reloaded.title'))).toBeNull();
  });

  it.each([
    { what: 'refused', reply: () => problem(403, 'NOT_PERMITTED'), read: 0, said: 'saveFailed' },
    {
      what: 'without an answer',
      reply: (): Response => {
        throw new TypeError('Failed to fetch');
      },
      read: 500,
      said: 'left.saveUnknown',
    },
  ])('#638: a later save $what is seen under the notice of a refused publish', async ({ reply, read, said }) => {
    replies.update = reply;
    // As R43: a question over a model that is a draft. It may be saved, not published.
    const question = {
      questionId: 'k9',
      type: 'TEXTURE_CLICK',
      questionText: 'Kde?',
      points: 1,
      modelId: 'm2',
      textureId: 't1',
      key: { type: 'TEXTURE_CLICK', areaId: 'a-pol' },
    };
    await openStored(storedQuiz([question]));
    const u = user();
    await openList();
    await waitFor(() =>
      expect(
        screen.getAllByText(new RegExp(t('findings.MODEL_NOT_PUBLISHED', { question: 1 }).slice(0, 30))).length,
      ).toBeGreaterThan(0),
    );
    await u.click(screen.getByRole('button', { name: t('bar.publish') }));
    expect(await screen.findByText(t('blocked.titlePublish'))).toBeTruthy();
    readStatus = read;
    enter(field(t('basics.name')), ' moje');
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(1));
    expect(await screen.findByText(t(said))).toBeTruthy();
    // What kept the quiz from being published still holds.
    expect(screen.getByText(t('blocked.titlePublish'))).toBeTruthy();
  });

  it('#432: a reload after a refused publish replaces its notice: only "Načtena aktuální verze" is shown and focused', async () => {
    let updates = 0;
    replies.update = () =>
      ++updates === 1 ? json(storedQuiz([single], { version: 4 })) : problem(409, 'VERSION_CONFLICT');
    replies.publish = () =>
      problem(422, 'MODEL_NOT_PUBLISHED', [{ pointer: '/questions/0/options/0/text', code: 'OPTION_TEXT_EMPTY' }]);
    replies.reload = () => storedQuiz([single], { name: 'Přejmenoval někdo jiný', version: 6 });
    await openStored();
    const u = user();
    await u.click(screen.getByRole('button', { name: t('bar.publish') }));
    expect(await screen.findByText(t('publishFailed.title'))).toBeTruthy();
    // The refused publish's own alert, with the server's finding, belongs to the version it was refused for.
    const refusal = screen.getByText(t('blocked.titlePublish')).closest('[tabindex="-1"]')!;
    const finding = refusal.querySelector('li')!.textContent!;
    expect(finding).toBeTruthy();
    enter(field(t('basics.name')), ' moje');
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    await u.click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
    const notice = await screen.findByText(t('reloaded.title'));
    await waitFor(() => expect(document.activeElement).toBe(noticeBox(notice)));
    expect(screen.queryByText(t('publishFailed.title'))).toBeNull();
    expect(screen.queryByText(t('blocked.titlePublish'))).toBeNull();
    expect(screen.queryAllByText(finding)).toHaveLength(0);
  });

  it('#432: a reload whose read fails does not claim the current version was loaded, and the edits stay in the form', async () => {
    replies.update = () => problem(409, 'VERSION_CONFLICT');
    await openStored();
    const u = user();
    enter(field(t('basics.name')), ' moje');
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    stored = null; // the reload answers 404
    await u.click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
    await waitFor(() => expect(sent('GET', '/api/quizzes/q1/with-answers')).toHaveLength(2));
    await act(async () => {});
    expect(screen.queryByText(t('reloaded.title'))).toBeNull();
    expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Kosti stehna moje');
  });

  it('#432: the reloaded editor offers the unsaved edits after the notice; "Obnovit" takes the notice away', async () => {
    replies.update = () => problem(409, 'VERSION_CONFLICT');
    replies.reload = () => storedQuiz([single], { name: 'Přejmenoval někdo jiný', version: 4 });
    await openStored();
    const u = user();
    enter(field(t('basics.name')), ' moje');
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    await u.click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
    const notice = await screen.findByText(t('reloaded.title'));
    const offer = await screen.findByRole('button', { name: t('localDraft.restore') });
    // Reading on from the focused notice reaches the offer (it comes after the notice in the document).
    expect(notice.compareDocumentPosition(offer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await u.click(offer);
    await waitFor(() => expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Kosti stehna moje'));
    expect(screen.queryByText(t('reloaded.title'))).toBeNull();
  });

  it('#438: "Obnovit" after the reload replaces "Načtena aktuální verze" with "Obnoveny neuložené změny" and focuses it', async () => {
    replies.update = () => problem(409, 'VERSION_CONFLICT');
    replies.reload = () => storedQuiz([single], { name: 'Přejmenoval někdo jiný', version: 4 });
    await openStored();
    const u = user();
    enter(field(t('basics.name')), ' moje');
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    await u.click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
    expect(await screen.findByText(t('reloaded.title'))).toBeTruthy();
    // The first restart has no restored edits yet.
    expect(screen.queryByText(t('restored.title'))).toBeNull();
    screen.getByRole('button', { name: t('localDraft.restore') }).focus();
    await u.keyboard('{Enter}');
    await waitFor(() => expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Kosti stehna moje'));
    const notice = await screen.findByText(t('restored.title'));
    await waitFor(() => expect(document.activeElement).toBe(noticeBox(notice)));
    // One notice at a time: the reload's notice is gone, not stacked above the restore's.
    expect(screen.queryByText(t('reloaded.title'))).toBeNull();
  });

  it('#438: a reload whose read fails (5xx) says so in a focused notice; the edits stay, and "Zkusit znovu" fails again or loads', async () => {
    replies.update = () => problem(409, 'VERSION_CONFLICT');
    await openStored();
    const u = user();
    enter(field(t('basics.name')), ' moje');
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    readStatus = 503; // the read fails on the server's side: worth another try
    within(dialog)
      .getByRole('button', { name: t('conflict.reload') })
      .focus();
    await u.keyboard('{Enter}');
    const notice = await screen.findByText(t('reloadFailed.title'));
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(noticeBox(notice));
    expect(screen.getByText(t('reloadFailed.text'))).toBeTruthy();
    // Focused, so not an alert as well (read once).
    expect(notice.closest('[role="alert"]')).toBeNull();
    expect(screen.queryByText(t('reloaded.title'))).toBeNull();
    expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Kosti stehna moje');

    // Fails again: the notice stays and takes the focus back from its button, so the failure is read again.
    const retry = screen.getByRole('button', { name: t('common.retry') });
    retry.focus();
    await u.keyboard('{Enter}');
    await waitFor(() => expect(sent('GET', '/api/quizzes/q1/with-answers')).toHaveLength(3));
    await waitFor(() => expect(document.activeElement).toBe(noticeBox(screen.getByText(t('reloadFailed.title')))));
    expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Kosti stehna moje');

    // Loads: the editor restarts from the read version, and only "Načtena aktuální verze" is shown and focused.
    readStatus = 0;
    replies.reload = () => storedQuiz([single], { name: 'Přejmenoval někdo jiný', version: 4 });
    screen.getByRole('button', { name: t('common.retry') }).focus();
    await u.keyboard('{Enter}');
    await waitFor(() => expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Přejmenoval někdo jiný'));
    const reloaded = await screen.findByText(t('reloaded.title'));
    await waitFor(() => expect(document.activeElement).toBe(noticeBox(reloaded)));
    expect(screen.queryByText(t('reloadFailed.title'))).toBeNull();
  });

  it('#438: a failed second reload replaces "Načtena aktuální verze" of the first with its own notice, not stacked', async () => {
    replies.update = () => problem(409, 'VERSION_CONFLICT');
    replies.reload = () => storedQuiz([single], { name: 'Přejmenoval někdo jiný', version: 4 });
    await openStored();
    const u = user();
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    await u.click(
      within(await screen.findByRole('alertdialog', { name: t('conflict.title') })).getByRole('button', {
        name: t('conflict.reload'),
      }),
    );
    expect(await screen.findByText(t('reloaded.title'))).toBeTruthy();
    enter(field(t('basics.name')), ' moje');
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    stored = null; // the second read answers 404
    await u.click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
    const notice = await screen.findByText(t('reloadFailed.title'));
    await waitFor(() => expect(document.activeElement).toBe(noticeBox(notice)));
    expect(screen.queryByText(t('reloaded.title'))).toBeNull();
    expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Přejmenoval někdo jiný moje');
  });

  it.each([404, 410])(
    '#438: a reload refused with %i (the quiz is gone) says so and offers the quiz list, not "Zkusit znovu"',
    async (status) => {
      replies.update = () => problem(409, 'VERSION_CONFLICT');
      await openStored();
      const u = user();
      enter(field(t('basics.name')), ' moje');
      await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
      const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
      readStatus = status;
      await u.click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
      const notice = await screen.findByText(t('reloadFailed.title'));
      await waitFor(() => expect(document.activeElement).toBe(noticeBox(notice)));
      const box = notice.closest('[tabindex="-1"]') as HTMLElement;
      expect(box.textContent).toContain(t('reloadFailed.gone'));
      expect(box.textContent).toContain(t('reloadFailed.text'));
      expect(within(box).queryByRole('button', { name: t('common.retry') })).toBeNull();
      expect(
        within(box)
          .getByRole('link', { name: t('load.list') })
          .getAttribute('href'),
      ).toBe('/quizzes');
      expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Kosti stehna moje');
    },
  );

  it("#438: a reload refused with 403 says the quiz is no longer the author's to edit and offers the quiz list", async () => {
    replies.update = () => problem(409, 'VERSION_CONFLICT');
    await openStored();
    const u = user();
    enter(field(t('basics.name')), ' moje');
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    readStatus = 403;
    await u.click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
    const notice = await screen.findByText(t('load.notOwner.title'));
    await waitFor(() => expect(document.activeElement).toBe(noticeBox(notice)));
    const box = notice.closest('[tabindex="-1"]') as HTMLElement;
    expect(box.textContent).toContain(t('load.notOwner.text'));
    expect(box.textContent).not.toContain(t('reloadFailed.gone'));
    expect(within(box).queryByRole('button', { name: t('common.retry') })).toBeNull();
    expect(within(box).getByRole('link', { name: t('load.list') })).toBeTruthy();
    expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Kosti stehna moje');
  });

  it('#438: a reload that fails with 5xx keeps "Zkusit znovu" and offers no way out of the editor', async () => {
    replies.update = () => problem(409, 'VERSION_CONFLICT');
    await openStored();
    const u = user();
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    readStatus = 500;
    await u.click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
    const notice = await screen.findByText(t('reloadFailed.title'));
    await waitFor(() => expect(document.activeElement).toBe(noticeBox(notice)));
    const box = notice.closest('[tabindex="-1"]') as HTMLElement;
    expect(within(box).getByRole('button', { name: t('common.retry') })).toBeTruthy();
    expect(within(box).queryByRole('link')).toBeNull();
    expect(box.textContent).not.toContain(t('reloadFailed.gone'));
  });

  it('#438: a second "Zůstat v editoru" gives the focus back again', async () => {
    undo = focusFixup();
    replies.update = () => problem(409, 'VERSION_CONFLICT');
    await openStored();
    const u = user();
    enter(field(t('basics.name')), ' moje');
    for (let i = 0; i < 2; i++) {
      await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
      const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
      await u.click(within(dialog).getByRole('button', { name: t('conflict.back') }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByRole('button', { name: t('bar.saveDraft') })),
      );
    }
  });

  it('#438: while "Zkusit znovu" reads, the notice stays and the button is pending (a second press sends nothing)', async () => {
    replies.update = () => problem(409, 'VERSION_CONFLICT');
    await openStored();
    const u = user();
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    readStatus = 503;
    await u.click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
    await screen.findByText(t('reloadFailed.title'));
    // The next read waits until released, so the test can look at the notice while it is pending.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const original = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation(async (...args: Parameters<typeof original>) => {
      const reply = original(...args);
      if (String(args[0]).includes('/with-answers')) await gate;
      return reply;
    });
    try {
      const retry = screen.getByRole('button', { name: t('common.retry') });
      retry.focus();
      await u.keyboard('{Enter}');
      await waitFor(() => expect(sent('GET', '/api/quizzes/q1/with-answers')).toHaveLength(3));
      expect(screen.getByText(t('reloadFailed.title'))).toBeTruthy();
      expect(retry.getAttribute('aria-disabled')).toBe('true');
      await u.keyboard('{Enter}');
      await u.click(retry);
      release();
      await waitFor(() => expect(document.activeElement).toBe(noticeBox(screen.getByText(t('reloadFailed.title')))));
      expect(sent('GET', '/api/quizzes/q1/with-answers')).toHaveLength(3);
    } finally {
      fetchSpy.mockImplementation(original);
    }
  });

  it('#438: "Zůstat v editoru" gives the focus back to "Uložit koncept", whose save met the conflict', async () => {
    undo = focusFixup();
    replies.update = () => problem(409, 'VERSION_CONFLICT');
    await openStored();
    const u = user();
    enter(field(t('basics.name')), ' moje');
    const save = screen.getByRole('button', { name: t('bar.saveDraft') });
    await u.click(save);
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    await u.click(within(dialog).getByRole('button', { name: t('conflict.back') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t('bar.saveDraft') }));
    expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Kosti stehna moje');
    expect(screen.queryByText(t('reloadFailed.title'))).toBeNull();
  });

  it('#438: closing the conflict with Escape after "Publikovat" gives the focus back to "Publikovat"', async () => {
    undo = focusFixup();
    replies.update = () => problem(409, 'VERSION_CONFLICT');
    await openStored();
    const u = user();
    enter(field(t('basics.name')), ' moje');
    await u.click(screen.getByRole('button', { name: t('bar.publish') }));
    await screen.findByRole('alertdialog', { name: t('conflict.title') });
    await u.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t('bar.publish') }));
  });

  it('#438: in a published quiz "Zůstat v editoru" gives the focus back to "Uložit změny"', async () => {
    undo = focusFixup();
    replies.update = () => problem(409, 'VERSION_CONFLICT');
    await openStored(storedQuiz([single], { state: 'published' }));
    const u = user();
    enter(field(t('basics.name')), '!');
    await u.click(screen.getByRole('button', { name: t('bar.savePublished') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    await u.click(within(dialog).getByRole('button', { name: t('conflict.back') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: t('bar.savePublished') })),
    );
  });

  it('QZ-011: a 422 of the server lands at the field it points to: the question opens and takes the focus', async () => {
    replies.update = () =>
      problem(422, 'VALIDATION_FAILED', [
        { pointer: '/questions/0/options/1/text', code: 'OPTION_TEXT_TOO_LONG', params: { max: 500 } },
      ]);
    await openStored();
    const u = user();
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    const alert = await screen.findByText(t('blocked.titleSave'));
    expect(alert).toBeTruthy();
    const sentence = t('findings.OPTION_TEXT_TOO_LONG', { question: 1, max: 500 });
    expect((await screen.findAllByText(sentence)).length).toBeGreaterThan(0);
    await waitFor(() => expect(document.activeElement?.getAttribute('tabindex')).toBe('-1'));
    // The card opened by itself, and Kontrola's "Přejít" focuses the option's own field.
    await openList();
    await u.click(screen.getAllByRole('button', { name: t('check.goTo') })[0]!);
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: t('choice.option', { n: 2 }) }));
  });

  it('QZ-011: the alert of a refusal takes the focus whenever it is mounted, not only when a frame comes after it', async () => {
    // The worst order a loaded runner can produce: every frame callback runs at once, before React has committed the alert.
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
    try {
      replies.update = () =>
        problem(422, 'VALIDATION_FAILED', [
          { pointer: '/questions/0/options/1/text', code: 'OPTION_TEXT_TOO_LONG', params: { max: 500 } },
        ]);
      await openStored();
      await user().click(screen.getByRole('button', { name: t('bar.saveDraft') }));
      const alert = (await screen.findByText(t('blocked.titleSave'))).closest('[tabindex="-1"]');
      expect(alert).toBeTruthy();
      await waitFor(() => expect(document.activeElement).toBe(alert));
    } finally {
      vi.unstubAllGlobals();
      vi.stubGlobal('fetch', fetchSpy);
    }
  });

  it(
    'publish after create: a refused publish leaves the stored draft, opens its edit page and shows the finding at the question',
    async () => {
      replies.publish = () =>
        problem(422, 'MODEL_NOT_PUBLISHED', [{ pointer: '/questions/0/options/0/text', code: 'OPTION_TEXT_EMPTY' }]);
      await openNew();
      const u = user();
      enter(field(t('basics.name')), 'N');
      enter(field(t('basics.description')), 'P');
      enter(screen.getByRole('textbox', { name: t('card.text') }), 'Q?');
      enter(screen.getByRole('textbox', { name: t('choice.option', { n: 1 }) }), 'a');
      enter(screen.getByRole('textbox', { name: t('choice.option', { n: 2 }) }), 'b');
      await u.click(screen.getByRole('radio', { name: t('choice.correctSingle', { n: 1 }) }));
      await u.click(screen.getByRole('button', { name: t('bar.publish') }));
      await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
      expect(await screen.findByText(t('publishFailed.title'))).toBeTruthy();
      expect(sent('POST', '/api/quizzes')).toHaveLength(1);
    },
    LONG,
  );

  it('#385: a refused publish of a stored quiz restarts the editor from the stored version – the focus goes to the notice, not to <body>', async () => {
    replies.publish = () =>
      problem(422, 'MODEL_NOT_PUBLISHED', [{ pointer: '/questions/0/options/0/text', code: 'OPTION_TEXT_EMPTY' }]);
    await openStored();
    const publish = screen.getByRole('button', { name: t('bar.publish') });
    publish.focus();
    await user().keyboard('{Enter}');
    const notice = await screen.findByText(t('publishFailed.title'));
    expect(currentLocation()).toBe('/quizzes/q1/edit');
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(noticeBox(notice));
    // Focused, so not an alert as well (read once).
    expect(notice.closest('[role="alert"]')).toBeNull();
  });

  // #676: signing out asks the same way before it drops anything.
  it('a name typed by keyboard counts as unsaved for whoever asks', async () => {
    const unsaved = () => !window.dispatchEvent(new Event('mish:leave-guard-check', { cancelable: true }));
    await openStored();
    expect(unsaved()).toBe(false);
    field(t('basics.name')).focus();
    await user().keyboard('!');
    expect(unsaved()).toBe(true);
  });

  it('a reload asks while the save is on its way, not once it is stored', async () => {
    const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const usual = replies.update;
    replies.update = () => gate.then(() => usual()) as unknown as Response;
    await openStored();
    enter(field(t('basics.name')), '!');
    await user().click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(1));
    expect(reloadAsks()).toBe(true);
    await act(async () => release());
    await waitFor(() => expect(screen.queryByText(`· ${t('bar.dirty')}`)).toBeNull());
    expect(reloadAsks()).toBe(false);
  });

  it('#715: the text is stored as the save goes out, and stays when it is left and the save fails', async () => {
    let reject!: (error: Error) => void;
    const gate = new Promise<Response>((_, refuse) => (reject = refuse));
    replies.update = () => gate as unknown as Response;
    const record = () => written('alice-sub:quiz:q1')?.body as { name: string } | undefined;
    await openStored();
    const u = user();
    enter(field(t('basics.name')), '!');
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    // Well before the five seconds of the usual write.
    await waitFor(() => expect(record()?.name).toContain('!'));
    await u.click(screen.getByRole('button', { name: t('bar.cancel') }));
    const dialog = await screen.findByRole('alertdialog', { name: i18n.t('common:save.leave.title') });
    await u.click(within(dialog).getByRole('button', { name: i18n.t('common:save.leave.leave') }));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/q1'));
    await act(async () => reject(new TypeError('Failed to fetch')));
    expect(record()?.name).toContain('!');
  });

  it('a save that succeeds late: what was typed in the editor opened meanwhile is still offered', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const usual = replies.update;
    replies.update = () => gate.then(() => usual()) as unknown as Response;
    const record = () => written('alice-sub:quiz:q1');
    await openStored();
    const u = user();
    enter(field(t('basics.name')), '!');
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    await u.click(screen.getByRole('button', { name: t('bar.cancel') }));
    const dialog = await screen.findByRole('alertdialog', { name: i18n.t('common:save.leave.title') });
    await u.click(within(dialog).getByRole('button', { name: i18n.t('common:save.leave.leave') }));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/q1'));
    await act(async () => void (await goTo('/quizzes/q1/edit')));
    await screen.findByRole('button', { name: t('localDraft.restore') });
    enter(field(t('basics.name')), ' jinak');
    await act(async () => void window.dispatchEvent(new Event('pagehide')));
    expect((record()?.body as { name: string }).name).toContain(' jinak');
    await act(async () => release());
    await waitFor(() => expect(record()).toMatchObject({ kept: true }));
  });

  it('a save that fails under the question about leaving: after "Zůstat" the keyboard is on the save button', async () => {
    let reject!: (error: Error) => void;
    const gate = new Promise<Response>((_, refuse) => (reject = refuse));
    replies.update = () => gate as unknown as Response;
    await openStored();
    const u = user();
    enter(field(t('basics.name')), '!');
    const saveDraft = () => screen.getByRole('button', { name: t('bar.saveDraft') });
    await u.click(saveDraft());
    // As a browser, which takes the focus from a disabled button (jsdom leaves it); then a way out as Back.
    (document.activeElement as HTMLElement).blur();
    const link = Object.assign(document.createElement('a'), { href: '/models' });
    document.body.append(link);
    fireEvent.click(link);
    link.remove();
    await screen.findByRole('alertdialog', { name: i18n.t('common:save.leave.title') });
    await act(async () => reject(new TypeError('Failed to fetch')));
    const dialog = await screen.findByRole('alertdialog', { name: t('leave.title') });
    await u.click(within(dialog).getByRole('button', { name: t('leave.stay') }));
    await waitFor(() => expect(document.activeElement).toBe(saveDraft()));
  });

  it('unsaved changes: "Zrušit" asks "Odejít bez uložení?", staying keeps the form and leaving goes to the quiz', async () => {
    await openStored();
    const u = user();
    enter(field(t('basics.name')), '!');
    await u.click(screen.getByRole('button', { name: t('bar.cancel') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('leave.title') });
    await u.click(within(dialog).getByRole('button', { name: t('leave.stay') }));
    expect(currentLocation()).toBe('/quizzes/q1/edit');
    await u.click(screen.getByRole('button', { name: t('bar.cancel') }));
    await u.click(
      within(await screen.findByRole('alertdialog', { name: t('leave.title') })).getByRole('button', {
        name: t('leave.leave'),
      }),
    );
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/q1'));
  });

  it('a quiz of another teacher is not edited here (D1): the page says so, no form', async () => {
    stored = storedQuiz([single], { ownerId: 'dana-sub' });
    render(remote(i18n, '/quizzes/q1/edit'));
    expect(await screen.findByText(t('load.notOwner.title'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('bar.saveDraft') })).toBeNull();
  });

  it('a quiz that does not exist: "Kvíz se nepodařilo načíst" with the way back', async () => {
    render(remote(i18n, '/quizzes/q1/edit'));
    expect(await screen.findByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') })).toBeTruthy();
    // #993: a teacher is not offered joining by a code, only students are.
    expect(screen.queryByRole('link', { name: i18n.t('common:unavailable.join') })).toBeNull();
    expect(screen.getByRole('link', { name: t('load.list') })).toBeTruthy();
  });
});

describe('the form belongs to the author (DEVCR M3-8)', () => {
  it('a refetch on window focus does not replace unsaved edits; a later save meets the 409 dialog', async () => {
    replies.update = () => problem(409, 'VERSION_CONFLICT');
    replies.reload = () => storedQuiz([single], { name: 'Jiné okno', version: 4 });
    await openStored();
    const u = user();
    await u.type(field(t('basics.name')), ' moje');
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(sent('GET', '/api/quizzes/q1/with-answers')).toHaveLength(1);
    expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Kosti stehna moje');
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    expect(await screen.findByRole('alertdialog', { name: t('conflict.title') })).toBeTruthy();
  });

  it('the answer key does not stay in the query cache once the editor is left', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    stored = storedQuiz([single]);
    render(remote(i18n, '/quizzes/q1/edit', queryClient));
    await screen.findByRole('textbox', { name: new RegExp(`^${t('basics.name')}`) });
    expect(queryClient.getQueryData(['/api/quizzes/q1/with-answers'])).toBeTruthy();
    cleanup();
    await waitFor(() => expect(queryClient.getQueryData(['/api/quizzes/q1/with-answers'])).toBeUndefined());
  });

  it(
    'one Idempotency-Key until the create is answered: a save after an edit repeats the first request (#646)',
    async () => {
      let attempts = 0;
      replies.create = () =>
        ++attempts < 3 ? problem(503, 'SERVICE_UNAVAILABLE') : json(createdQuiz('new1', {}), 201);
      await openNew();
      const u = user();
      enter(field(t('basics.name')), 'N');
      enter(field(t('basics.description')), 'P');
      enter(screen.getByRole('textbox', { name: t('card.text') }), 'Q?');
      enter(screen.getByRole('textbox', { name: t('choice.option', { n: 1 }) }), 'a');
      enter(screen.getByRole('textbox', { name: t('choice.option', { n: 2 }) }), 'b');
      await u.click(screen.getByRole('radio', { name: t('choice.correctSingle', { n: 1 }) }));
      const save = () => u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
      await save();
      await waitFor(() => expect(sent('POST', '/api/quizzes')).toHaveLength(1));
      await save();
      await waitFor(() => expect(sent('POST', '/api/quizzes')).toHaveLength(2));
      enter(field(t('basics.name')), '2');
      await save();
      await waitFor(() => expect(sent('POST', '/api/quizzes')).toHaveLength(3));
      const keys = sent('POST', '/api/quizzes').map((c) => c.headers.get('Idempotency-Key'));
      expect(keys[1]).toBe(keys[0]);
      expect(keys[2]).toBe(keys[0]);
      expect(sent('POST', '/api/quizzes')[2]!.body).toEqual(sent('POST', '/api/quizzes')[0]!.body);
    },
    LONG,
  );
});

describe('the stored copy after a failed publish (#558)', () => {
  const failures = {
    'a refused publish': () =>
      problem(422, 'MODEL_NOT_PUBLISHED', [{ pointer: '/questions/0/options/0/text', code: 'OPTION_TEXT_EMPTY' }]),
    'a lost connection': (): Response => {
      throw new TypeError('Failed to fetch');
    },
  };
  const cases = (['new', 'existing'] as const).flatMap((kind) =>
    (Object.keys(failures) as (keyof typeof failures)[]).map((failure) => ({ kind, failure })),
  );

  it.each(cases)(
    '$kind quiz, $failure: the open editor goes on from the stored version, and once left the quiz is read again',
    async ({ kind, failure }) => {
      const id = kind === 'new' ? 'new1' : 'q1';
      const readPath = `/api/quizzes/${id}/with-answers`;
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const version = kind === 'new' ? 1 : 4;
      replies.publish = failures[failure];
      replies.update = () => {
        stored = { ...stored, version };
        return json(stored);
      };
      const u = user();
      if (kind === 'new') {
        render(remote(i18n, '/quizzes/new', queryClient));
        await screen.findByRole('heading', { level: 1, name: t('create.title') });
        enter(field(t('basics.name')), 'N');
        enter(field(t('basics.description')), 'P');
        enter(screen.getByRole('textbox', { name: t('card.text') }), 'Q?');
        enter(screen.getByRole('textbox', { name: t('choice.option', { n: 1 }) }), 'a');
        enter(screen.getByRole('textbox', { name: t('choice.option', { n: 2 }) }), 'b');
        await u.click(screen.getByRole('radio', { name: t('choice.correctSingle', { n: 1 }) }));
      } else {
        stored = storedQuiz([single]);
        render(remote(i18n, '/quizzes/q1/edit', queryClient));
        await screen.findByRole('textbox', { name: new RegExp(`^${t('basics.name')}`) });
      }
      const reads = sent('GET', readPath).length;

      await u.click(screen.getByRole('button', { name: t('bar.publish') }));
      expect(await screen.findByText(t('publishFailed.title'))).toBeTruthy();
      await waitFor(() => expect(currentLocation()).toBe(`/quizzes/${id}/edit`));
      // The stored answer is the editor's copy: it needs no read (the connection may be gone). Only a publish without an
      // answer reads the quiz once, to find out how it ended (#582).
      expect(sent('GET', readPath)).toHaveLength(reads + (failure === 'a lost connection' ? 1 : 0));

      // A second save goes from the stored version: no conflict.
      stored = storedQuiz([single], { id, version });
      replies.update = () => json({ ...(stored as object), version: version + 1 });
      await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
      await waitFor(() => expect(showToast).toHaveBeenLastCalledWith({ tone: 'success', title: t('toast.saved') }));
      expect((sent('PUT', `/api/quizzes/${id}`).at(-1)!.body as { version: number }).version).toBe(version);
      expect(screen.queryByRole('alertdialog')).toBeNull();
      cleanup();
    },
    LONG,
  );

  it.each(cases)(
    '$kind quiz, $failure: leaving the editor drops the copy, and the next opening reads the current version',
    async ({ kind, failure }) => {
      const id = kind === 'new' ? 'new1' : 'q1';
      const key = [`/api/quizzes/${id}/with-answers`];
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      replies.publish = failures[failure];
      replies.update = () => {
        stored = { ...stored, version: 4 };
        return json(stored);
      };
      const u = user();
      if (kind === 'new') {
        render(remote(i18n, '/quizzes/new', queryClient));
        await screen.findByRole('heading', { level: 1, name: t('create.title') });
        enter(field(t('basics.name')), 'N');
        enter(field(t('basics.description')), 'P');
        enter(screen.getByRole('textbox', { name: t('card.text') }), 'Q?');
        enter(screen.getByRole('textbox', { name: t('choice.option', { n: 1 }) }), 'a');
        enter(screen.getByRole('textbox', { name: t('choice.option', { n: 2 }) }), 'b');
        await u.click(screen.getByRole('radio', { name: t('choice.correctSingle', { n: 1 }) }));
      } else {
        stored = storedQuiz([single]);
        render(remote(i18n, '/quizzes/q1/edit', queryClient));
        await screen.findByRole('textbox', { name: new RegExp(`^${t('basics.name')}`) });
      }
      await u.click(screen.getByRole('button', { name: t('bar.publish') }));
      expect(await screen.findByText(t('publishFailed.title'))).toBeTruthy();
      // A quiz the editor has just created is not read back: there is no copy of it at all.
      if (kind !== 'new') expect(queryClient.getQueryData(key)).toBeTruthy();

      await u.click(screen.getByRole('button', { name: t('bar.show') }));
      await waitFor(() => expect(currentLocation()).toBe(`/quizzes/${id}`));
      await waitFor(() => expect(queryClient.getQueryData(key)).toBeUndefined());
      cleanup();

      stored = storedQuiz([single], { id, name: 'Jiné okno', version: 9 });
      render(remote(i18n, `/quizzes/${id}/edit`, queryClient));
      await waitFor(() => expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Jiné okno'));
    },
    LONG,
  );
});

describe('the Idempotency-Key after a lost answer (#524)', () => {
  it(
    'kept when the answer is lost, new for the next create of the same quiz',
    async () => {
      let attempts = 0;
      replies.create = () => {
        if (++attempts === 1) throw new TypeError('Failed to fetch');
        return json(createdQuiz('new1', {}), 201);
      };
      const u = user();
      const fill = async () => {
        await openNew();
        enter(field(t('basics.name')), 'N');
        enter(field(t('basics.description')), 'P');
        enter(screen.getByRole('textbox', { name: t('card.text') }), 'Q?');
        enter(screen.getByRole('textbox', { name: t('choice.option', { n: 1 }) }), 'a');
        enter(screen.getByRole('textbox', { name: t('choice.option', { n: 2 }) }), 'b');
        await u.click(screen.getByRole('radio', { name: t('choice.correctSingle', { n: 1 }) }));
      };
      const save = async (count: number) => {
        await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
        await waitFor(() => expect(sent('POST', '/api/quizzes')).toHaveLength(count));
      };
      const keys = () => sent('POST', '/api/quizzes').map((c) => c.headers.get('Idempotency-Key'));
      await fill();
      await save(1);
      await screen.findByRole('alert');
      await save(2);
      expect(keys()[1]).toBe(keys()[0]);
      cleanup();
      drafts.store!.data.clear();
      await fill();
      await save(3);
      expect(keys()[2]).not.toBe(keys()[1]);
    },
    LONG,
  );
});

describe('plain text (QZ-036, R42, S12)', () => {
  it(
    'texts that look like HTML stay text: the corpus of @mish/content renders no element and no handler',
    async () => {
      const questions = XSS_CORPUS.slice(0, 60).map((sample, i) => ({
        questionId: `x${i}`,
        type: 'SINGLE_CHOICE',
        questionText: sample.html,
        points: 1,
        options: [item(`a${i}`, sample.html), item(`b${i}`, sample.html)],
        key: { type: 'SINGLE_CHOICE', correctItemId: `a${i}` },
      }));
      await openStored(storedQuiz(questions, { name: XSS_CORPUS[0]!.html, description: XSS_CORPUS[5]!.html }));
      const main = document.querySelector('main')!;
      expect(
        main.querySelectorAll(
          'script, img, iframe, object, embed, video, form, base, meta, link, style, svg[onload], [onerror], [onload], [onfocus], [onclick], [onmouseover]',
        ),
      ).toHaveLength(
        // The only svg of the page are the editor's own arrow icons: none carries a handler.
        0,
      );
      // The outline shows the sample as text, and the field holds it as a value.
      expect(rowItems()[1]!.textContent).toContain(XSS_CORPUS[1]!.html);
      expect((screen.getAllByRole('textbox', { name: t('card.text') })[5] as HTMLInputElement).value).toBe(
        XSS_CORPUS[5]!.html,
      );
      expect((field(t('basics.name')) as HTMLInputElement).value).toBe(XSS_CORPUS[0]!.html);
    },
    LONG,
  );
});

describe('leaving and the local draft (#67, R57, NAV-006, NAV-007)', () => {
  const seed = (record: Partial<DraftRecord> = {}, name = 'Rozepsaný kvíz') =>
    drafts.store!.put('alice-sub:quiz:q1', {
      baseVersion: 3,
      savedAt: Date.now() + 1000,
      body: { ...fromQuiz(storedQuiz([single]) as never), name },
      ...record,
    });

  it('NAV-006: Zůstat, Odejít bez uložení and Uložit koncept; the last saves, then goes on', async () => {
    await openStored();
    const u = user();
    enter(field(t('basics.name')), '!');
    await u.click(screen.getByRole('button', { name: t('bar.cancel') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('leave.title') });
    expect(within(dialog).getByRole('button', { name: t('leave.stay') })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: t('leave.leave') })).toBeTruthy();
    await u.click(within(dialog).getByRole('button', { name: t('leave.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(1));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/q1'));
  });

  it('NAV-006: a published quiz says "Uložit změny" instead', async () => {
    await openStored(storedQuiz([single], { state: 'published' }));
    const u = user();
    enter(field(t('basics.name')), '!');
    await u.click(screen.getByRole('button', { name: t('bar.cancel') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('leave.title') });
    expect(within(dialog).getByRole('button', { name: t('leave.savePublished') })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: t('leave.saveDraft') })).toBeNull();
  });

  it('NAV-007: a newer local version is offered and Obnovit puts it into the form', async () => {
    await seed();
    await openStored();
    await user().click(await screen.findByRole('button', { name: t('localDraft.restore') }));
    await waitFor(() => expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Rozepsaný kvíz'));
  });

  it('NAV-007: "Obnovit" refused by a full storage says that the space is used up and what to do', async () => {
    await seed();
    await openStored();
    const restore = await screen.findByRole('button', { name: t('localDraft.restore') });
    enter(field(t('basics.name')), ' jinak');
    drafts.store!.change = () => Promise.reject(new DOMException('no room', 'QuotaExceededError'));
    await user().click(restore);
    expect(await screen.findByText(t('localDraft.full'))).toBeTruthy();
    expect(screen.queryByText(t('localDraft.failed'))).toBeNull();
  });

  it('#724: a restored draft with a deleted chapter says so instead of its id, and "Kontrola" finds it', async () => {
    await seed({ body: { ...fromQuiz(storedQuiz([single]) as never), chapterId: 'deleted-chapter' } });
    await openStored();
    await user().click(await screen.findByRole('button', { name: t('localDraft.restore') }));
    const chapter = await screen.findByRole('button', { name: new RegExp(`^${t('basics.chapter')}`) });
    await waitFor(() => expect(chapter.textContent).toBe(t('basics.chapterGone')));
    await openList();
    await waitFor(() => expect(document.body.textContent).toContain(t('findings.CHAPTER_NOT_FOUND')));
    expect(screen.queryByText('deleted-chapter')).toBeNull();
  });

  it('#438: "Obnovit" restarts the form and gives the focus to "Obnoveny neuložené změny", not to <body>', async () => {
    await seed();
    await openStored();
    const u = user();
    const restore = await screen.findByRole('button', { name: t('localDraft.restore') });
    // Not before the restore: the form shows the stored quiz then.
    expect(screen.queryByText(t('restored.title'))).toBeNull();
    restore.focus();
    await u.keyboard('{Enter}');
    await waitFor(() => expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Rozepsaný kvíz'));
    const notice = await screen.findByText(t('restored.title'));
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(noticeBox(notice));
    expect(screen.getByText(t('restored.text'))).toBeTruthy();
    // Focused, so not a live region as well (read once).
    expect(notice.closest('[role="alert"], [role="status"]')).toBeNull();
    expect(screen.queryByText(t('reloaded.title'))).toBeNull();
  });

  it('#438: "Zahodit" restores nothing and shows no "Obnoveny neuložené změny"', async () => {
    await seed();
    await openStored();
    await user().click(await screen.findByRole('button', { name: t('localDraft.discard') }));
    await waitFor(() => expect(screen.queryByRole('button', { name: t('localDraft.restore') })).toBeNull());
    await act(async () => {});
    expect(screen.queryByText(t('restored.title'))).toBeNull();
    expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Kosti stehna');
  });

  it('#443: "Zahodit" puts the keyboard on the first field of the form (the name), not on <body>', async () => {
    await seed();
    await openStored();
    const u = user();
    const discard = await screen.findByRole('button', { name: t('localDraft.discard') });
    discard.focus();
    await u.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('button', { name: t('localDraft.restore') })).toBeNull());
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(field(t('basics.name')));
    expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Kosti stehna');
  });

  it('#438: a failed reload after "Obnovit" replaces "Obnoveny neuložené změny" with its own notice and takes the focus', async () => {
    await seed();
    replies.update = () => problem(409, 'VERSION_CONFLICT');
    await openStored();
    const u = user();
    await u.click(await screen.findByRole('button', { name: t('localDraft.restore') }));
    await screen.findByText(t('restored.title'));
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    readStatus = 503;
    await u.click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
    const notice = await screen.findByText(t('reloadFailed.title'));
    await waitFor(() => expect(document.activeElement).toBe(noticeBox(notice)));
    expect(screen.queryByText(t('restored.title'))).toBeNull();
    expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Rozepsaný kvíz');
  });

  it('NAV-007: an older local version is not offered', async () => {
    await seed({ baseVersion: 1, savedAt: Date.now() - 60_000 });
    await openStored(storedQuiz([single], { updated: new Date().toISOString() }));
    await waitFor(() => expect(drafts.store!.data.size).toBe(1));
    await act(async () => {});
    expect(screen.queryByRole('button', { name: t('localDraft.restore') })).toBeNull();
  });

  it('NAV-007: a draft based on an older server version warns that the quiz changed in the meantime', async () => {
    await seed({ baseVersion: 2 });
    await openStored();
    expect(await screen.findByText(t('localDraft.outdated'))).toBeTruthy();
  });

  it('NAV-007: the record is deleted after the save', async () => {
    await seed();
    await openStored();
    const u = user();
    await u.click(await screen.findByRole('button', { name: t('localDraft.restore') }));
    await waitFor(() => expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Rozepsaný kvíz'));
    await u.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(1));
    await waitFor(() => expect(drafts.store!.data.size).toBe(0));
  });

  it('NAV-007: Odejít bez uložení deletes the local record (a deliberate discard)', async () => {
    await seed();
    await openStored();
    const u = user();
    await screen.findByRole('button', { name: t('localDraft.restore') });
    enter(field(t('basics.name')), '!');
    await u.click(screen.getByRole('button', { name: t('bar.cancel') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('leave.title') });
    await u.click(within(dialog).getByRole('button', { name: t('leave.leave') }));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/q1'));
    // What was typed now goes with the answer; the offer was not answered, so its text stays.
    await waitFor(() =>
      expect([...drafts.store!.data.values()].map((r) => (r.body as { name: string }).name)).toEqual([
        'Rozepsaný kvíz',
      ]),
    );
  });
});

describe('#443 "Zkusit znovu" of the model of a texture question', () => {
  const textureQuestion = {
    questionId: 'k9',
    type: 'TEXTURE_CLICK',
    questionText: 'Kde?',
    points: 1,
    modelId: 'm1',
    textureId: 't1',
    key: { type: 'TEXTURE_CLICK', areaId: 'a-pol' },
  };
  /** The editor of a quiz whose texture question's model could not be read: its card open, the focus on the retry. */
  async function failedModel() {
    modelStatus = 503;
    stored = storedQuiz([textureQuestion]);
    render(remote(i18n, '/quizzes/q1/edit'));
    await screen.findByRole('textbox', { name: new RegExp(`^${t('basics.name')}`) });
    const expand = screen.queryByRole('button', { name: t('card.expandOf', { n: 1 }) });
    if (expand) await user().click(expand);
    return screen.findByRole('button', { name: t('common.retry') });
  }
  const holdModel = () => {
    let release: () => void = () => undefined;
    modelGate = new Promise<void>((resolve) => (release = resolve));
    return () => {
      modelGate = null;
      release();
    };
  };
  const press = async (button: HTMLElement) => {
    button.focus();
    await user().keyboard('{Enter}');
  };

  it('a successful retry puts the keyboard on the texture select it enabled, not while the model loads', async () => {
    const retry = await failedModel();
    modelStatus = 200;
    const release = holdModel();
    await press(retry);
    expect(await screen.findByText(t('texture.loading'))).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(document.body);
    release();
    const select = screen.getByRole('combobox', { name: new RegExp(`^${t('texture.texture')}`) });
    await waitFor(() => expect(document.activeElement).toBe(select));
    expect((select as HTMLSelectElement).disabled).toBe(false);
  });

  it('a retry that fails again puts the keyboard on the new "Zkusit znovu"', async () => {
    const retry = await failedModel();
    const release = holdModel();
    await press(retry);
    expect(await screen.findByText(t('texture.loading'))).toBeTruthy();
    release();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: t('common.retry') })));
  });

  /** The control of a question's model, which offers the change (#994). */
  const modelControl = () =>
    screen.getByRole('button', { name: new RegExp(`${t('texture.changeOf', { name: '', n: 1 })}$`) });

  it('a retry that answers "not there" (no retry button any more) puts the keyboard on the model\'s "Změnit"', async () => {
    const retry = await failedModel();
    modelStatus = 404;
    const release = holdModel();
    await press(retry);
    expect(await screen.findByText(t('texture.loading'))).toBeTruthy();
    release();
    expect(await screen.findByText(t('texture.missing'))).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(modelControl()));
  });

  it('a successful retry of a model without textures with areas (the select stays disabled) goes to "Změnit"', async () => {
    const retry = await failedModel();
    modelStatus = 200;
    modelBare = true;
    const release = holdModel();
    await press(retry);
    expect(await screen.findByText(t('texture.loading'))).toBeTruthy();
    release();
    expect(await screen.findByText(t('texture.noAreas'))).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(modelControl()));
  });
});

describe('a save or publish that ends after the author left the editor (#574)', () => {
  const refusal = () =>
    problem(422, 'MODEL_NOT_PUBLISHED', [{ pointer: '/questions/0/options/0/text', code: 'OPTION_TEXT_EMPTY' }]);
  const published = () => json({ id: 'q1', state: 'published', version: 5 });

  const lost = (): Response => {
    throw new TypeError('Failed to fetch');
  };

  it.each([
    { what: 'a refused publish', answer: refusal, toast: { tone: 'warning', title: 'publishFailed.title' } },
    {
      what: "a publish after someone else's change",
      answer: () => problem(409, 'VERSION_CONFLICT'),
      toast: { tone: 'warning', title: 'publishConflict.title' },
    },
    {
      what: 'a publish whose answer is lost and that was not stored',
      answer: lost,
      toast: { tone: 'warning', title: 'publishFailed.title' },
    },
    {
      what: 'a publish whose answer is lost',
      answer: lost,
      read: 500,
      toast: { tone: 'warning', title: 'publishUnknown.title' },
    },
    {
      what: 'a publish met by an outage',
      answer: () => problem(503, 'SERVICE_UNAVAILABLE'),
      read: 500,
      toast: { tone: 'warning', title: 'publishUnknown.title' },
    },
    {
      what: 'a publish that timed out',
      answer: () => problem(408, 'REQUEST_TIMEOUT'),
      read: 500,
      toast: { tone: 'warning', title: 'publishUnknown.title' },
    },
    { what: 'a publish', answer: published, toast: { tone: 'success', title: 'toast.published' } },
  ])(
    '$what: the author stays in the other quiz with the typed text, and a message says what happened',
    async ({ answer, toast, read }) => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      replies.publish = () => gate.then(answer) as unknown as Response;
      // The save raises the version; the server holds it unless a publish went through.
      replies.update = () => {
        stored = { ...stored, version: 4 };
        return json(stored);
      };
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      stored = storedQuiz([single]);
      render(remote(i18n, '/quizzes/q1/edit', queryClient));
      await screen.findByRole('textbox', { name: new RegExp(`^${t('basics.name')}`) });
      // A record the purge and the next editor leave alone: only the end of the save takes it away.
      await drafts.store!.put('alice-sub:quiz:q1', {
        baseVersion: 3,
        savedAt: Date.now(),
        body: fromQuiz(stored as never),
      });
      await user().click(screen.getByRole('button', { name: t('bar.publish') }));
      await waitFor(() => expect(sent('POST', '/api/quizzes/q1/publish')).toHaveLength(1));

      await act(async () => void (await goTo('/quizzes/new')));
      await screen.findByRole('heading', { level: 1, name: t('create.title') });
      enter(field(t('basics.name')), 'Jiný kvíz');
      vi.mocked(showToast).mockClear();
      readStatus = read ?? 0;
      await act(async () => release());

      await waitFor(() =>
        expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ tone: toast.tone, title: t(toast.title) })),
      );
      // After a publish it also says who sees the quiz.
      const who = toast.title === 'toast.published' ? ` · ${t('toast.seenBy.chapter')}` : '';
      expect(vi.mocked(showToast).mock.calls.at(-1)![0].description).toBe(`Kosti stehna${who}`);
      expect(currentLocation()).toBe('/quizzes/new');
      expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Jiný kvíz');
      expect(screen.queryByRole('alertdialog')).toBeNull();
      // Neither the copy with the answers (#558) nor the local draft of the saved quiz stays behind.
      expect(queryClient.getQueryData(['/api/quizzes/q1/with-answers'])).toBeUndefined();
      await waitFor(() => expect(items().includes('alice-sub:quiz:q1')).toBe(false));
      // Back returns to where the author came from: the history entry was not overwritten.
      await act(async () => void (await goTo(-1)));
      expect(currentLocation()).toBe('/quizzes/q1/edit');
    },
    LONG,
  );

  it('with the editor open the success message is as before, without the name', async () => {
    await openStored();
    vi.mocked(showToast).mockClear();
    await user().click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    await waitFor(() => expect(showToast).toHaveBeenCalled());
    expect(vi.mocked(showToast).mock.calls).toStrictEqual([[{ tone: 'success', title: t('toast.saved') }]]);
  });

  it(
    'a new quiz, a refused publish: the copy with the answers is not stored (#558)',
    async () => {
      let release!: (response: Response) => void;
      replies.publish = () => new Promise<Response>((resolve) => (release = resolve)) as unknown as Response;
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(remote(i18n, '/quizzes/new', queryClient));
      await screen.findByRole('heading', { level: 1, name: t('create.title') });
      enter(field(t('basics.name')), 'Nový');
      enter(field(t('basics.description')), 'P');
      enter(screen.getByRole('textbox', { name: t('card.text') }), 'Q?');
      enter(screen.getByRole('textbox', { name: t('choice.option', { n: 1 }) }), 'a');
      enter(screen.getByRole('textbox', { name: t('choice.option', { n: 2 }) }), 'b');
      await user().click(screen.getByRole('radio', { name: t('choice.correctSingle', { n: 1 }) }));
      await user().click(screen.getByRole('button', { name: t('bar.publish') }));
      await waitFor(() => expect(sent('POST', '/api/quizzes/new1/publish')).toHaveLength(1));
      await act(async () => void (await goTo('/quizzes')));
      vi.mocked(showToast).mockClear();
      await act(async () => release(refusal()));

      await waitFor(() =>
        expect(showToast).toHaveBeenCalledWith({
          tone: 'warning',
          title: t('publishFailed.title'),
          description: 'Nový',
        }),
      );
      expect(currentLocation()).toBe('/quizzes');
      expect(queryClient.getQueryData(['/api/quizzes/new1/with-answers'])).toBeUndefined();
    },
    LONG,
  );

  it(
    'the same quiz opened again meanwhile keeps what is typed there',
    async () => {
      let release!: (response: Response) => void;
      replies.publish = () => new Promise<Response>((resolve) => (release = resolve)) as unknown as Response;
      await openStored();
      await user().click(screen.getByRole('button', { name: t('bar.publish') }));
      await waitFor(() => expect(sent('POST', '/api/quizzes/q1/publish')).toHaveLength(1));
      await act(async () => void (await goTo('/quizzes/new')));
      await screen.findByRole('heading', { level: 1, name: t('create.title') });
      await act(async () => void (await goTo('/quizzes/q1/edit')));
      enter(await screen.findByRole('textbox', { name: new RegExp(`^${t('basics.name')}`) }), ' moje');
      await act(async () => release(refusal()));
      // Anything that renders the edit page again (here a fragment in the address, as a skip link sets).
      await act(async () => void (await goTo('/quizzes/q1/edit#main')));
      expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Kosti stehna moje');
    },
    LONG,
  );
});

/** #1050: the author closes the dialog of the ended sign-in, so the waiting request gets its 401; then signs in again. */
async function giveUpSigningIn() {
  await new Promise((resolve) => setTimeout(resolve, 100));
  getAuthClient().dismissReauthentication();
  await new Promise((resolve) => setTimeout(resolve, 100));
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'Alice')).restore();
}

describe('a save that fails after the author left the editor (#584)', () => {
  const lost = (): Response => {
    throw new TypeError('Failed to fetch');
  };
  const record = () => written('alice-sub:quiz:q1')?.body as { name: string } | undefined;

  async function saveAndLeave(reply: () => Response) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    replies.update = () => gate.then(reply) as unknown as Response;
    await openStored();
    enter(field(t('basics.name')), ' nově');
    await user().click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(1));
    await act(async () => void (await goTo('/quizzes/new')));
    await screen.findByRole('heading', { level: 1, name: t('create.title') });
    vi.mocked(showToast).mockClear();
    return async () => {
      await act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    };
  }

  it.each([
    { what: 'refused', reply: () => problem(422, 'X'), title: 'left.notSaved' },
    { what: 'met by someone else’s change', reply: () => problem(409, 'VERSION_CONFLICT'), title: 'left.saveConflict' },
    { what: 'without an answer', reply: lost, title: 'left.notSaved' },
    { what: 'met by an outage', reply: () => problem(503, 'SERVICE_UNAVAILABLE'), title: 'left.notSaved' },
    { what: 'timed out', reply: () => problem(408, 'REQUEST_TIMEOUT'), title: 'left.notSaved' },
    {
      what: 'without an answer or a readable quiz',
      reply: () => ((readStatus = 500), lost()),
      title: 'left.saveUnknown',
    },
    {
      what: 'without an answer, then signed out (#1050)',
      reply: () => ((readStatus = 401), lost()),
      title: 'left.saveUnknown',
    },
  ])(
    'a save $what: a warning names the quiz, and its draft is offered again',
    async ({ reply, title }) => {
      const open = await saveAndLeave(reply);
      await open();
      await act(giveUpSigningIn);
      await waitFor(() =>
        expect(vi.mocked(showToast).mock.calls).toStrictEqual([
          [{ tone: 'warning', title: t(title), description: t('left.draft', { name: 'Kosti stehna nově' }) }],
        ]),
      );
      expect(currentLocation()).toBe('/quizzes/new');
      expect(record()?.name).toBe('Kosti stehna nově');
      readStatus = 0;
      await act(async () => void (await goTo('/quizzes/q1/edit')));
      await user().click(await screen.findByRole('button', { name: t('localDraft.restore') }));
      expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Kosti stehna nově');
    },
    LONG,
  );

  it('the offer in the quiz opened meanwhile goes away once the save has worked', async () => {
    const open = await saveAndLeave(() => json({ ...(stored as object), version: 4 }));
    await act(async () => void (await goTo('/quizzes/q1/edit')));
    await screen.findByRole('button', { name: t('localDraft.restore') });
    await open();
    await waitFor(() => expect(screen.queryByRole('button', { name: t('localDraft.restore') })).toBeNull());
  });

  it('no draft is promised when it could not be stored', async () => {
    const put = vi.spyOn(drafts.store!, 'put').mockRejectedValue(new Error('QuotaExceededError'));
    try {
      const open = await saveAndLeave(() => problem(422, 'X'));
      await open();
      await waitFor(() =>
        expect(vi.mocked(showToast).mock.calls).toStrictEqual([
          [{ tone: 'warning', title: t('left.notSaved'), description: 'Kosti stehna nově' }],
        ]),
      );
    } finally {
      put.mockRestore();
    }
  });
});

describe('what the editor says after a publish that did not end well', () => {
  const refused = () =>
    problem(422, 'MODEL_NOT_PUBLISHED', [{ pointer: '/questions/0/options/0/text', code: 'OPTION_TEXT_EMPTY' }]);
  const lost = (): Response => {
    throw new TypeError('Failed to fetch');
  };
  /** The save is stored as version 4; `after` is what the server holds once the publish has been tried. */
  function publishEndsWith(answer: () => Response, after: Record<string, unknown> = { version: 4 }) {
    replies.update = () => {
      stored = { ...stored, version: 4 };
      return json(stored);
    };
    replies.publish = () => {
      stored = { ...stored, ...after };
      return answer();
    };
  }
  const publish = () => user().click(screen.getByRole('button', { name: t('bar.publish') }));
  const saveDraft = () => user().click(screen.getByRole('button', { name: t('bar.saveDraft') }));
  const name = () => (field(t('basics.name')) as HTMLInputElement).value;

  it('a publish the server refuses is said as preventing only the publishing; the draft can be saved', async () => {
    publishEndsWith(refused);
    await openStored();
    await publish();
    expect(await screen.findByText(t('publishFailed.title'))).toBeTruthy();
    const check = within(screen.getByRole('region', { name: t('check.title') }));
    expect(check.getByRole('status').textContent).toBe(t('check.summary', { errors: 0, warnings: 1 }));
    await saveDraft();
    await waitFor(() => expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(2));
  });

  it(
    '#575: the notice and findings of a refused publish do not come back over a changed version',
    async () => {
      publishEndsWith(refused);
      await openStored();
      await publish();
      expect(await screen.findByText(t('publishFailed.title'))).toBeTruthy();
      expect(
        screen.getAllByText(new RegExp(t('findings.OPTION_TEXT_EMPTY', { question: 1, n: 1 }))).length,
      ).toBeGreaterThan(0);
      await act(async () => void (await goTo('/quizzes/new')));
      await screen.findByRole('heading', { level: 1, name: t('create.title') });
      stored = { ...stored, name: 'Změněný', version: 9 };
      await act(async () => void (await goTo(-1)));
      await waitFor(() => expect(name()).toBe('Změněný'));
      expect(screen.queryByText(t('publishFailed.title'))).toBeNull();
      expect(screen.queryByText(t('blocked.titlePublish'))).toBeNull();
    },
    LONG,
  );

  it.each(['the next press', 'the return to the tab'])(
    '#580: a model published elsewhere is read again on %s, and the publish goes through',
    async (when) => {
      replies.publish = () => json({ id: 'q1', state: 'published', version: 5 });
      await openStored(
        storedQuiz([
          {
            questionId: 'k9',
            type: 'TEXTURE_CLICK',
            questionText: 'Kde?',
            points: 1,
            modelId: 'm2',
            textureId: 't1',
            key: { type: 'TEXTURE_CLICK', areaId: 'a-pol' },
          },
        ]),
      );
      const finding = new RegExp(t('findings.MODEL_NOT_PUBLISHED', { question: 1 }).slice(0, 30));
      await openList();
      await waitFor(() => expect(screen.getAllByText(finding).length).toBeGreaterThan(0));
      await publish();
      expect(await screen.findByText(t('blocked.titlePublish'))).toBeTruthy();
      expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(0);
      m2State = 'published';
      if (when === 'the return to the tab') {
        act(() => focusManager.setFocused(false));
        act(() => focusManager.setFocused(true));
        await waitFor(() => expect(screen.queryByText(finding)).toBeNull());
      }
      await publish();
      await waitFor(() => expect(sent('POST', '/api/quizzes/q1/publish')).toHaveLength(1));
      expect(screen.queryByText(t('blocked.titlePublish'))).toBeNull();
    },
    LONG,
  );

  it(
    '#582: a publish whose answer is lost but which is stored ends as published',
    async () => {
      publishEndsWith(lost, { version: 5, state: 'published' });
      await openStored();
      vi.mocked(showToast).mockClear();
      await publish();
      await waitFor(() => expect(currentLocation()).toBe('/quizzes/q1'));
      expect(vi.mocked(showToast).mock.calls).toStrictEqual([
        [{ tone: 'success', title: t('toast.published'), description: t('toast.seenBy.chapter') }],
      ]);
    },
    LONG,
  );

  it(
    '#582: a publish that was not stored is reported as not published, and the next save goes through',
    async () => {
      publishEndsWith(lost);
      await openStored();
      await publish();
      expect(await screen.findByText(t('publishFailed.title'))).toBeTruthy();
      replies.update = () => json({ ...stored, version: 5 });
      await saveDraft();
      await waitFor(() => expect(showToast).toHaveBeenLastCalledWith({ tone: 'success', title: t('toast.saved') }));
      expect((sent('PUT', '/api/quizzes/q1').at(-1)!.body as { version: number }).version).toBe(4);
    },
    LONG,
  );

  it.each([
    { what: '#599: a publish refused for a version conflict', answer: () => problem(409, 'VERSION_CONFLICT') },
    { what: '#582: a lost publish followed by a change of someone else', answer: lost },
  ])(
    '$what: the quiz is saved and changed since, the current version is offered',
    async ({ answer }) => {
      publishEndsWith(answer, { version: 6, name: 'Cizí', state: 'published' });
      await openStored();
      enter(field(t('basics.name')), ' moje');
      await publish();
      const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
      expect(dialog.textContent).toContain(t('publishConflict.text', { who: 'other' }));
      expect(screen.queryByText(t('publishFailed.title'))).toBeNull();
      await user().click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
      await waitFor(() => expect(name()).toBe('Cizí'));
      expect(screen.getByText(t('reloaded.title'))).toBeTruthy();
      expect(screen.queryByText(t('publishFailed.title'))).toBeNull();
    },
    LONG,
  );

  it(
    '#582: when the quiz cannot be read after a lost publish, the result is called unknown',
    async () => {
      publishEndsWith(() => {
        readStatus = 500;
        return lost();
      });
      await openStored();
      await publish();
      const dialog = await screen.findByRole('alertdialog', { name: t('publishUnknown.title') });
      expect(dialog.textContent).toContain(t('publishUnknown.text'));
      expect(screen.queryByText(t('publishFailed.title'))).toBeNull();
      // The same dialog's text does not stay for a later conflict of a save.
      await user().click(within(dialog).getByRole('button', { name: t('conflict.back') }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      readStatus = 0;
      replies.update = () => problem(409, 'VERSION_CONFLICT');
      await saveDraft();
      expect((await screen.findByRole('alertdialog', { name: t('conflict.title') })).textContent).toContain(
        t('conflict.text', { who: 'other' }),
      );
    },
    LONG,
  );

  it(
    '#599: a new quiz changed before its publish stays on its edit page, which loads the change; no second create',
    async () => {
      replies.publish = () => {
        stored = storedQuiz([single], { id: 'new1', name: 'Cizí', version: 3 });
        return problem(409, 'VERSION_CONFLICT');
      };
      await openNew();
      const u = user();
      enter(field(t('basics.name')), 'N');
      enter(field(t('basics.description')), 'P');
      enter(screen.getByRole('textbox', { name: t('card.text') }), 'Q?');
      enter(screen.getByRole('textbox', { name: t('choice.option', { n: 1 }) }), 'a');
      enter(screen.getByRole('textbox', { name: t('choice.option', { n: 2 }) }), 'b');
      await u.click(screen.getByRole('radio', { name: t('choice.correctSingle', { n: 1 }) }));
      await publish();
      const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
      await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
      await u.click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
      await waitFor(() => expect(name()).toBe('Cizí'));
      expect(screen.queryByText(t('publishFailed.title'))).toBeNull();
      expect(sent('POST', '/api/quizzes')).toHaveLength(1);
    },
    LONG,
  );

  const textureQuestion = {
    questionId: 'k9',
    type: 'TEXTURE_CLICK',
    questionText: 'Kde?',
    points: 1,
    modelId: 'm2',
    textureId: 't1',
    key: { type: 'TEXTURE_CLICK', areaId: 'a-pol' },
  };
  const restoreOffer = () => screen.queryByRole('button', { name: t('localDraft.restore') });
  const now = () => new Date(Date.now() - 5).toISOString();
  /** The text is typed and already stored locally, some time before anybody else saves. */
  async function typeAndStore() {
    enter(field(t('basics.name')), ' moje');
    act(() => void window.dispatchEvent(new Event('pagehide')));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  }
  const someoneElse = () => (stored = { ...stored, name: 'Cizí', version: 9, updated: now() });

  it.each(['a save', 'a publish changed since', 'a publish of unknown result'])(
    'B1: after %s the typed text is offered again over the current version',
    async (what) => {
      if (what === 'a save')
        replies.update = () => {
          someoneElse();
          return problem(409, 'VERSION_CONFLICT');
        };
      else
        publishEndsWith(() => {
          someoneElse();
          if (what === 'a publish changed since') return problem(409, 'VERSION_CONFLICT');
          readStatus = 500;
          return lost();
        });
      await openStored();
      await typeAndStore();
      if (what === 'a save') await saveDraft();
      else await publish();
      const dialog = await screen.findByRole('alertdialog');
      if (what === 'a save') expect(dialog.textContent).toContain(t('conflict.reloadNote'));
      readStatus = 0;
      await user().click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
      await waitFor(() => expect(name()).toBe('Cizí'));
      await user().click(await screen.findByRole('button', { name: t('localDraft.restore') }));
      await waitFor(() => expect(name()).toBe('Kosti stehna moje'));
    },
    LONG,
  );

  it(
    'B1: when the text cannot be stored, the conflict dialog says it will be lost',
    async () => {
      const put = vi.spyOn(drafts.store!, 'put').mockRejectedValue(new Error('quota'));
      replies.update = () => problem(409, 'VERSION_CONFLICT');
      await openStored();
      enter(field(t('basics.name')), ' moje');
      await saveDraft();
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog.textContent).toContain(t('conflict.lostNote'));
      expect(dialog.textContent).not.toContain(t('conflict.reloadNote'));
      put.mockRestore();
    },
    LONG,
  );

  it(
    'm6: with nothing unsaved the conflict dialog says nothing about unsaved changes',
    async () => {
      replies.update = () => problem(409, 'VERSION_CONFLICT');
      await openStored();
      await saveDraft();
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog.textContent).not.toContain(t('conflict.lostNote'));
      expect(dialog.textContent).not.toContain(t('conflict.reloadNote'));
      expect(restoreOffer()).toBeNull();
    },
    LONG,
  );

  /** A publish whose result cannot be learnt, after which the author stays and the connection comes back. */
  async function stayAfterUnknown(after: Record<string, unknown>) {
    publishEndsWith(() => {
      readStatus = 500;
      return lost();
    }, after);
    await openStored();
    enter(field(t('basics.name')), ' moje');
    await publish();
    const dialog = await screen.findByRole('alertdialog', { name: t('publishUnknown.title') });
    await user().click(within(dialog).getByRole('button', { name: t('conflict.back') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    readStatus = 0;
    // The server's version check.
    replies.update = () => {
      const { version } = sent('PUT', '/api/quizzes/q1').at(-1)!.body as { version: number };
      return version === stored!['version']
        ? json({ ...stored, version: version + 1 })
        : problem(409, 'VERSION_CONFLICT');
    };
  }

  const saveDraftPuts = () => sent('PUT', '/api/quizzes/q1').length;

  it(
    'M2: unknown, then staying, where the publish did not happen: the next save goes through',
    async () => {
      await stayAfterUnknown({ version: 4 });
      // m5: the editor's copy stayed, so another render of the page keeps the form.
      await act(async () => void (await goTo('/quizzes/q1/edit#main')));
      expect(name()).toBe('Kosti stehna moje');
      await saveDraft();
      await waitFor(() => expect(showToast).toHaveBeenLastCalledWith({ tone: 'success', title: t('toast.saved') }));
      expect((sent('PUT', '/api/quizzes/q1').at(-1)!.body as { version: number }).version).toBe(4);
    },
    LONG,
  );

  it.each([
    { what: 'the publish happened', after: { version: 5, state: 'published' } },
    { what: 'someone else saved', after: { version: 9 } },
    { what: 'someone else published and unpublished', after: { version: 6 } },
  ])(
    'unknown, then staying, where $what: nothing is written, the current version is offered and the text on it',
    async ({ after }) => {
      await stayAfterUnknown(after);
      const written = saveDraftPuts();
      enter(field(t('basics.name')), ' dál');
      await saveDraft();
      const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
      expect(dialog.textContent).toContain(t('conflict.movedText'));
      expect(dialog.textContent).toContain(t('conflict.reloadNote'));
      expect(saveDraftPuts()).toBe(written);
      expect(stored).toMatchObject({ name: 'Kosti stehna', ...after });
      await user().click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
      await waitFor(() => expect(name()).toBe('Kosti stehna'));
      if (after.state === 'published') {
        expect(screen.queryByRole('button', { name: t('bar.saveDraft') })).toBeNull();
        expect(screen.getByRole('button', { name: t('bar.savePublished') })).toBeTruthy();
      }
      await user().click(await screen.findByRole('button', { name: t('localDraft.restore') }));
      await waitFor(() => expect(name()).toBe('Kosti stehna moje dál'));
      expect(saveDraftPuts()).toBe(written);
    },
    LONG,
  );

  it.each(['open', 'left'])(
    'm3: unknown, then staying: when the read before the next save fails, nothing was saved (editor %s)',
    async (editor) => {
      await stayAfterUnknown({ version: 4 });
      const written = saveDraftPuts();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const usual = fetchSpy.getMockImplementation()!;
      fetchSpy.mockImplementation(async (input, init) => {
        if (String(input).includes('/q1/with-answers')) {
          await gate;
          return lost();
        }
        return usual(input, init);
      });
      try {
        vi.mocked(showToast).mockClear();
        await saveDraft();
        if (editor === 'left') await act(async () => void (await goTo('/quizzes/new')));
        await act(async () => release());
        if (editor === 'left')
          await waitFor(() =>
            expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ title: t('left.notSaved') })),
          );
        else expect(await screen.findByText(t('saveFailed'))).toBeTruthy();
        expect(saveDraftPuts()).toBe(written);
      } finally {
        fetchSpy.mockImplementation(usual);
      }
    },
    LONG,
  );

  it(
    'm1: the restore is offered also when the client clock is behind the server',
    async () => {
      replies.update = () => {
        stored = { ...stored, name: 'Cizí', version: 9, updated: new Date(Date.now() + 60_000).toISOString() };
        return problem(409, 'VERSION_CONFLICT');
      };
      await openStored();
      await typeAndStore();
      await saveDraft();
      const dialog = await screen.findByRole('alertdialog');
      await user().click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
      await waitFor(() => expect(name()).toBe('Cizí'));
      expect(await screen.findByRole('button', { name: t('localDraft.restore') })).toBeTruthy();
    },
    LONG,
  );

  it(
    'm4: "Uložit koncept" of the leave dialog during the read of the models saves once, without the publish',
    async () => {
      await openStored(storedQuiz([textureQuestion]));
      const finding = new RegExp(t('findings.MODEL_NOT_PUBLISHED', { question: 1 }).slice(0, 30));
      await openList();
      await waitFor(() => expect(screen.getAllByText(finding).length).toBeGreaterThan(0));
      let release!: () => void;
      modelGate = new Promise<void>((resolve) => (release = resolve));
      m2State = 'published';
      enter(field(t('basics.name')), ' psáno');
      // The save is held, so the editor stays while the read of the models ends.
      let answer!: (response: Response) => void;
      replies.update = () => new Promise<Response>((resolve) => (answer = resolve)) as unknown as Response;
      await publish();
      await user().click(screen.getByRole('button', { name: t('bar.cancel') }));
      const dialog = await screen.findByRole('alertdialog', { name: t('leave.title') });
      await user().click(within(dialog).getByRole('button', { name: t('leave.saveDraft') }));
      await waitFor(() => expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(1));
      await act(async () => release());
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(1);
      await act(async () => answer(json({ ...stored, version: 4 })));
      await waitFor(() => expect(currentLocation()).toBe('/quizzes/q1'));
      expect(sent('POST', '/api/quizzes/q1/publish')).toHaveLength(0);
    },
    LONG,
  );

  it.each(['changed', 'unknown'])(
    'M3: a later publish that ends as %s takes the notice of the refused one away',
    async (outcome) => {
      publishEndsWith(refused);
      await openStored();
      await publish();
      expect(await screen.findByText(t('publishFailed.title'))).toBeTruthy();
      replies.update = () => json({ ...stored, version: 5 });
      replies.publish = () => {
        if (outcome === 'changed') return problem(409, 'VERSION_CONFLICT');
        readStatus = 500;
        return lost();
      };
      await publish();
      const dialog = await screen.findByRole('alertdialog');
      await user().click(within(dialog).getByRole('button', { name: t('conflict.back') }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(screen.queryByText(t('publishFailed.title'))).toBeNull();
      expect(screen.queryByText(t('blocked.titlePublish'))).toBeNull();
    },
    LONG,
  );

  it.each(['stays', 'leaves'])(
    'm1: the author types while the models are read again and %s',
    async (what) => {
      replies.publish = () => json({ id: 'q1', state: 'published', version: 5 });
      // Something else on the page holds the model too: its read is then not cancelled with the editor.
      const queryClient = testQueryClient();
      stored = storedQuiz([textureQuestion]);
      render(remote(i18n, '/quizzes/q1/edit', queryClient));
      await screen.findByRole('textbox', { name: new RegExp(`^${t('basics.name')}`) });
      const unsubscribe = new QueryObserver(queryClient, getGetModelQueryOptions('m2')).subscribe(() => {});
      const finding = new RegExp(t('findings.MODEL_NOT_PUBLISHED', { question: 1 }).slice(0, 30));
      await openList();
      await waitFor(() => expect(screen.getAllByText(finding).length).toBeGreaterThan(0));
      let release!: () => void;
      modelGate = new Promise<void>((resolve) => (release = resolve));
      m2State = 'published';
      await publish();
      enter(field(t('basics.name')), ' psáno');
      const unload = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(unload);
      expect(unload.defaultPrevented).toBe(true);
      expect(screen.getByRole('button', { name: t('bar.saveDraft') })).toHaveProperty('disabled', true);
      if (what === 'leaves') await act(async () => void (await goTo('/quizzes/new')));
      await act(async () => release());
      if (what === 'leaves') {
        await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
        expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(0);
      } else {
        await waitFor(() => expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(1));
        expect(sent('PUT', '/api/quizzes/q1')[0]!.body).toMatchObject({ name: 'Kosti stehna psáno' });
      }
      unsubscribe();
    },
    LONG,
  );
});

describe('a save over the rate limit (429 of the gateway, no problem body)', () => {
  it(
    'says the server is busy and keeps what was typed',
    async () => {
      await openStored();
      replies.update = () => new Response(null, { status: 429 });
      enter(field(t('basics.name')), ' 2');
      await user().click(screen.getByRole('button', { name: t('bar.saveDraft') }));
      expect(await screen.findByText(i18n.t('common:serverBusy'))).toBeTruthy();
      expect((field(t('basics.name')) as HTMLInputElement).value).toBe('Kosti stehna 2');
    },
    LONG,
  );
});

/**
 * A server that stores what it is sent, under new ids for the items it did not have (R41), one version on. A gate holds
 * its answer; `lose` stores (or not) and then drops the answer.
 */
function storingServer() {
  const usual = fetchSpy.getMockImplementation()!;
  const server = {
    gate: undefined as Promise<void> | undefined,
    lose: undefined as 'stored' | 'not stored' | 'changed' | 'failed' | undefined,
    publish: undefined as (() => Response) | undefined,
  };
  let n = 0;
  const reId = (body: Record<string, unknown>) => {
    const known = new Set(JSON.stringify(stored ?? {}).match(/"s\d+"|"o\d+"/g));
    let text = JSON.stringify(body);
    for (const q of body['questions'] as { options?: { itemId: string }[] }[])
      for (const o of q.options ?? [])
        if (!known.has(`"${o.itemId}"`)) text = text.replaceAll(`"${o.itemId}"`, `"s${++n}"`);
    return JSON.parse(text) as Record<string, unknown>;
  };
  fetchSpy.mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'https://app');
    const method = init?.method ?? 'GET';
    const create = method === 'POST' && url.pathname === '/api/quizzes';
    if (url.pathname.endsWith('/publish') && server.publish) {
      calls.push({ method, url, body: JSON.parse(String(init?.body)), headers: new Headers() });
      return server.publish();
    }
    if (!create && method !== 'PUT') return usual(input, init);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ method, url, body, headers: new Headers() });
    const lose = server.lose;
    server.lose = undefined;
    if (!create && body['version'] !== stored!['version']) return problem(409, 'VERSION_CONFLICT');
    await server.gate;
    if (lose === 'failed') return problem(500, 'INTERNAL_ERROR');
    if (lose !== 'not stored') {
      const version = create ? 1 : (body['version'] as number) + 1;
      stored = { ...(stored ?? createdQuiz('new1', {})), ...reId(body), version };
      if (lose === 'changed') stored = { ...stored, name: 'Cizí' };
    }
    if (lose) throw new TypeError('Failed to fetch');
    return json(stored, create ? 201 : 200);
  });
  return { server, restore: () => fetchSpy.mockImplementation(usual) };
}

describe('text typed while a save runs, and a save without an answer (#590, #565, #583, #631)', () => {
  let fake: ReturnType<typeof storingServer>;
  beforeEach(() => {
    fake = storingServer();
    window.history.replaceState(null, '', '/');
    vi.mocked(showToast).mockClear();
  });
  afterEach(() => void fake.restore());

  const nameField = () => field(t('basics.name')) as HTMLInputElement;
  const press = (name: string) => user().click(screen.getByRole('button', { name: t(name) }));
  const puts = (id = 'q1') => sent('PUT', `/api/quizzes/${id}`).map((c) => c.body as Record<string, unknown>);
  const toasts = () => vi.mocked(showToast).mock.calls.map(([toast]) => toast.title);
  const optionIds = (body: Record<string, unknown>) =>
    (body['questions'] as { options: { itemId: string }[] }[])[0]!.options.map((o) => o.itemId);
  const hold = () => {
    let release!: () => void;
    fake.server.gate = new Promise((resolve) => (release = resolve));
    return () =>
      act(async () => {
        fake.server.gate = undefined;
        release();
      });
  };

  it.each([
    ['bar.saveDraft', 'draft'],
    ['bar.publish', 'main'],
  ])('a long "%s" is said in the bar, and the pressed button keeps the keyboard (#764)', async (button, which) => {
    await openStored();
    enter(nameField(), ' jedna');
    const answer = hold();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    fireEvent.click(screen.getByRole('button', { name: t(button) }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    const bar = screen.getByRole('region', { name: t('bar.label') });
    expect(within(bar).getByText(i18n.t('common:save.slow.title'))).toBeTruthy();
    const pressed = bar.querySelector(`[data-save-button="${which}"]`)!;
    expect(pressed.hasAttribute('disabled')).toBe(false);
    expect(pressed.getAttribute('aria-disabled')).toBe('true');
    vi.useRealTimers();
    await answer();
  });

  it('a published quiz: "Uložit změny" waits itself and keeps the keyboard (#764)', async () => {
    await openStored(storedQuiz([single], { state: 'published' }));
    enter(nameField(), ' jedna');
    const answer = hold();
    const button = screen.getByRole('button', { name: t('bar.savePublished') });
    fireEvent.click(button);
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    await answer();
  });

  async function fillNew() {
    await openNew();
    enter(nameField(), 'Nový');
    enter(field(t('basics.description')), 'Popis');
    enter(screen.getByRole('textbox', { name: t('card.text') }), 'Kolik?');
    enter(screen.getByRole('textbox', { name: t('choice.option', { n: 1 }) }), 'A');
    enter(screen.getByRole('textbox', { name: t('choice.option', { n: 2 }) }), 'B');
    await user().click(screen.getByRole('radio', { name: t('choice.correctSingle', { n: 1 }) }));
  }

  it.each([
    ['a stored quiz', 'alice-sub:quiz:q1~@other'],
    ['a stored quiz, copied by the earlier version', 'alice-sub:quiz:q1'],
    ['a new quiz', 'alice-sub:quiz:new~@other'],
  ])('#1080: a save of %s keeps the copy another window holds', async (what, at) => {
    await (what === 'a new quiz' ? fillNew() : openStored());
    if (what !== 'a new quiz') enter(nameField(), ' jedna');
    const other = { baseVersion: what === 'a new quiz' ? null : 3, savedAt: Date.now(), body: { name: 'Druhé okno' } };
    await drafts.store!.put(at, other);
    await press('bar.saveDraft');
    await waitFor(() => expect(toasts()).toHaveLength(1));
    // Where it is: under its own address, or already set aside to be offered by an editor opened on the saved item.
    await waitFor(() =>
      expect([...drafts.store!.data.values()]).toEqual([expect.objectContaining({ body: other.body, kept: true })]),
    );
  });

  it.each(['bar.saveDraft', 'bar.publish'])(
    'typed during "%s" of a stored quiz: it stays, the next save goes over the saved version',
    async (button) => {
      fake.server.publish = () => json({ id: 'q1', state: 'published', version: 5 });
      await openStored();
      enter(nameField(), ' jedna');
      const answer = hold();
      await press(button);
      await waitFor(() => expect(puts()).toHaveLength(1));
      enter(nameField(), ' dvě');
      await answer();
      const title = button === 'bar.publish' ? 'toast.publishedEarlier' : 'toast.savedEarlier';
      await waitFor(() => expect(toasts()).toEqual([t(title)]));
      expect(nameField().value).toBe('Kosti stehna jedna dvě');
      expect(screen.getByText(`· ${t('bar.dirty')}`)).toBeTruthy();
      expect(currentLocation()).toBe('/quizzes/q1/edit');
      // Later changes are kept locally against the saved version.
      await waitFor(() => expect(written('alice-sub:quiz:q1')?.baseVersion).toBeGreaterThan(3));
      const published = button === 'bar.publish';
      stored = { ...stored, state: published ? 'published' : 'draft', version: published ? 5 : 4 };
      const earlier = vi.mocked(showToast).mock.calls.at(-1)![0].id;
      expect(earlier).toBeTruthy();
      vi.mocked(closeToast).mockClear();
      await press(published ? 'bar.savePublished' : 'bar.saveDraft');
      expect(closeToast).toHaveBeenCalledWith(earlier);
      await waitFor(() => expect(toasts().at(-1)).toBe(t('toast.saved')));
      expect(puts()[1]).toMatchObject({ name: 'Kosti stehna jedna dvě', version: published ? 5 : 4 });
    },
  );

  it('typed during the create of a new quiz: the address is its edit page, the text stays, the ids are the server’s', async () => {
    await fillNew();
    const answer = hold();
    await press('bar.saveDraft');
    await waitFor(() => expect(sent('POST', '/api/quizzes')).toHaveLength(1));
    enter(nameField(), ' dál');
    await answer();
    await waitFor(() => expect(toasts()).toEqual([t('toast.savedEarlier')]));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
    expect(nameField().value).toBe('Nový dál');
    await waitFor(() => expect(items().includes('alice-sub:quiz:new1')).toBe(true));
    expect(items().includes('alice-sub:quiz:new')).toBe(false);
    expect(screen.queryByRole('button', { name: t('localDraft.restore') })).toBeNull();
    await press('bar.saveDraft');
    await waitFor(() => expect(puts('new1')).toHaveLength(1));
    expect(puts('new1')[0]).toMatchObject({ name: 'Nový dál', version: 1 });
    expect(optionIds(puts('new1')[0]!)).toEqual(['s1', 's2']);
  });

  it.each([
    { what: 'refused', reply: () => problem(422, 'MODEL_NOT_PUBLISHED'), notice: 'publishFailed.title' },
    { what: 'met by a change', reply: () => problem(409, 'VERSION_CONFLICT'), notice: 'publishConflict.text' },
  ])('typed during a create whose publish is $what: the text stays', async ({ reply, notice }) => {
    fake.server.publish = reply;
    await fillNew();
    const answer = hold();
    await press('bar.publish');
    await waitFor(() => expect(sent('POST', '/api/quizzes')).toHaveLength(1));
    enter(nameField(), ' dál');
    await answer();
    expect(await screen.findByText(t(notice, { who: 'other' }))).toBeTruthy();
    if (notice === 'publishConflict.text') await press('conflict.back');
    expect(nameField().value).toBe('Nový dál');
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
    await press('bar.saveDraft');
    await waitFor(() => expect(puts('new1')[0]).toMatchObject({ name: 'Nový dál', version: 1 }));
  });

  it('typed during a save, then left: the text stays in this browser', async () => {
    await openStored();
    const answer = hold();
    await press('bar.saveDraft');
    await waitFor(() => expect(puts()).toHaveLength(1));
    enter(nameField(), ' dál');
    await act(async () => void (await goTo('/models')));
    await answer();
    await waitFor(() =>
      expect(vi.mocked(showToast).mock.calls[0]?.[0]).toMatchObject({
        title: t('toast.saved'),
        description: t('left.draft', { name: 'Kosti stehna' }),
      }),
    );
    expect(written('alice-sub:quiz:q1')?.body).toMatchObject({ name: 'Kosti stehna dál' });
  });

  async function loseSave(lose: 'stored' | 'not stored' | 'changed' | 'failed') {
    await openStored();
    enter(nameField(), ' moje');
    fake.server.lose = lose;
    await press('bar.saveDraft');
  }

  it('a save without an answer that was stored is done', async () => {
    await loseSave('stored');
    await waitFor(() => expect(toasts()).toEqual([t('toast.saved')]));
  });

  it('a save without an answer that was not stored says so', async () => {
    await loseSave('not stored');
    expect(await screen.findByText(t('notSaved.text'))).toBeTruthy();
    expect(screen.getByText(t('saveFailed'))).toBeTruthy();
    await press('bar.saveDraft');
    await waitFor(() => expect(toasts()).toEqual([t('toast.saved')]));
    expect(puts().map((p) => p['version'])).toEqual([3, 3]);
  });

  it('a 500 on saving says the fault is ours and that it is not known whether it was saved (#723)', async () => {
    await loseSave('failed');
    expect(await screen.findByText(i18n.t('common:saveServerFault'))).toBeTruthy();
    expect(screen.queryByText(t('notSaved.text'))).toBeNull();
  });

  it('a save without an answer over which the quiz holds something else is a conflict', async () => {
    await loseSave('changed');
    expect(await screen.findByRole('alertdialog', { name: t('conflict.title') })).toBeTruthy();
  });

  it.each(['stored', 'not stored'] as const)(
    'not known (%s): the next save reads first, also after "Obnovit"',
    async (lose) => {
      await drafts.store!.put('alice-sub:quiz:q1', {
        baseVersion: 3,
        savedAt: Date.now() + 1000,
        body: { ...fromQuiz(storedQuiz([single]) as never), name: 'Rozepsaný' },
      });
      await openStored();
      await screen.findByRole('button', { name: t('localDraft.restore') });
      enter(nameField(), ' moje');
      fake.server.lose = lose;
      readStatus = 500;
      await press('bar.saveDraft');
      expect(await screen.findByText(t('saveUnknown.text'))).toBeTruthy();
      expect(screen.getByText(t('left.saveUnknown'))).toBeTruthy();
      readStatus = 0;
      await user().click(screen.getByRole('button', { name: t('localDraft.restore') }));
      await press('bar.saveDraft');
      await waitFor(() => expect(toasts().at(-1)).toBe(t('toast.saved')));
      expect(puts()[1]).toMatchObject({ name: 'Rozepsaný', version: lose === 'stored' ? 4 : 3 });
    },
  );

  it('#631: an unknown publish stays unknown after "Obnovit": the next save reads the version first', async () => {
    await drafts.store!.put('alice-sub:quiz:q1', {
      baseVersion: 3,
      savedAt: Date.now() + 1000,
      body: { ...fromQuiz(storedQuiz([single]) as never), name: 'Rozepsaný' },
    });
    fake.server.publish = () => {
      readStatus = 500;
      throw new TypeError('Failed to fetch');
    };
    await openStored();
    await screen.findByRole('button', { name: t('localDraft.restore') });
    await press('bar.publish');
    const dialog = await screen.findByRole('alertdialog', { name: t('publishUnknown.title') });
    await user().click(within(dialog).getByRole('button', { name: t('conflict.back') }));
    readStatus = 0;
    await user().click(screen.getByRole('button', { name: t('localDraft.restore') }));
    await press('bar.saveDraft');
    await waitFor(() => expect(toasts().at(-1)).toBe(t('toast.saved')));
    expect(puts()[1]).toMatchObject({ name: 'Rozepsaný', version: 4 });
  });

  it('#631: a local text equal to the loaded quiz is deleted, not offered after a later change', async () => {
    await drafts.store!.put('alice-sub:quiz:q1', {
      baseVersion: 2,
      savedAt: Date.now() + 1000,
      kept: true,
      body: fromQuiz(storedQuiz([single]) as never),
    });
    await openStored();
    await waitFor(() => expect(drafts.store!.data.size).toBe(0));
  });

  it('#631: a quiz deleted between the save and the publish is not shown as a saved draft', async () => {
    fake.server.publish = () => {
      stored = null;
      return problem(404, 'NOT_FOUND');
    };
    await openStored();
    await press('bar.publish');
    expect(await screen.findByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') })).toBeTruthy();
    expect(screen.queryByText(t('publishFailed.title'))).toBeNull();
  });
});

describe('a new quiz under the shell’s router', () => {
  let fake: ReturnType<typeof storingServer>;
  beforeEach(() => {
    fake = storingServer();
    window.history.replaceState(null, '', '/');
  });
  afterEach(() => void fake.restore());

  const nameField = () => field(t('basics.name')) as HTMLInputElement;
  const to = (path: string) => act(async () => void (await goTo(path)));
  const back = (steps: number) =>
    act(async () => {
      await goTo(steps);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  async function openCreate() {
    render(browserRemote(i18n, '/quizzes/new'));
    await screen.findByRole('heading', { level: 1, name: t('create.title') });
  }
  async function createAndStay() {
    await openCreate();
    enter(nameField(), 'Nový');
    enter(field(t('basics.description')), 'Popis');
    enter(screen.getByRole('textbox', { name: t('card.text') }), 'Kolik?');
    enter(screen.getByRole('textbox', { name: t('choice.option', { n: 1 }) }), 'A');
    enter(screen.getByRole('textbox', { name: t('choice.option', { n: 2 }) }), 'B');
    await user().click(screen.getByRole('radio', { name: t('choice.correctSingle', { n: 1 }) }));
    let release!: () => void;
    fake.server.gate = new Promise((resolve) => (release = resolve));
    await user().click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    await waitFor(() => expect(sent('POST', '/api/quizzes')).toHaveLength(1));
    const input = nameField();
    enter(input, ' dál');
    await act(async () => {
      fake.server.gate = undefined;
      release();
    });
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
    // The shell leaves the focus and the scroll of the form that goes on alone.
    expect(window.history.state.usr).toMatchObject(SAME_PAGE_STATE);
    return input;
  }

  it('a fragment link before the first save keeps the form', async () => {
    await openCreate();
    const input = nameField();
    enter(input, 'Nový');
    await followFragment();
    expect(nameField()).toBe(input);
    expect(input.value).toBe('Nový');
  });

  it('a create that stayed is on its edit page, the same form; a fragment link keeps it', async () => {
    const input = await createAndStay();
    expect(nameField()).toBe(input);
    await followFragment();
    expect(currentLocation()).toBe('/quizzes/new1/edit#main-content');
    expect(nameField()).toBe(input);
    expect(input.value).toBe('Nový dál');
  });

  it('after it: "new" is empty, back reads the quiz, forward is empty again, a reload reads it', async () => {
    await createAndStay();
    await to('/quizzes/new');
    await screen.findByRole('heading', { level: 1, name: t('create.title') });
    expect(nameField().value).toBe('');
    await back(-1);
    await waitFor(() => expect(nameField().value).toBe('Nový'));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
    await back(1);
    await waitFor(() => expect(nameField().value).toBe(''));
    cleanup();
    render(browserRemote(i18n, '/quizzes/new1/edit'));
    await waitFor(() => expect(nameField().value).toBe('Nový'));
  });

  it('after it, another quiz’s edit page shows that quiz', async () => {
    await createAndStay();
    stored = storedQuiz([single]);
    await to('/quizzes/q1/edit');
    await waitFor(() => expect(nameField().value).toBe('Kosti stehna'));
  });
});

describe('a quiz left while its save runs (#590)', () => {
  let fake: ReturnType<typeof storingServer>;
  beforeEach(() => {
    fake = storingServer();
    window.history.replaceState(null, '', '/');
    vi.mocked(showToast).mockClear();
  });
  afterEach(() => {
    fake.restore();
    vi.restoreAllMocks();
  });

  const nameField = () => field(t('basics.name')) as HTMLInputElement;
  const offer = () => screen.queryByRole('button', { name: t('localDraft.restore') });
  const keys = () => items();
  const to = (path: string) => act(async () => void (await goTo(path)));

  async function fill() {
    await openNew();
    enter(nameField(), 'Nový');
    enter(field(t('basics.description')), 'Popis');
    enter(screen.getByRole('textbox', { name: t('card.text') }), 'Kolik?');
    enter(screen.getByRole('textbox', { name: t('choice.option', { n: 1 }) }), 'A');
    enter(screen.getByRole('textbox', { name: t('choice.option', { n: 2 }) }), 'B');
    await user().click(screen.getByRole('radio', { name: t('choice.correctSingle', { n: 1 }) }));
  }
  /** Presses the button, types on, leaves, and only then lets the server answer. */
  async function saveAndLeave(button: string) {
    let release!: () => void;
    fake.server.gate = new Promise((resolve) => (release = resolve));
    const before = calls.length;
    await user().click(screen.getByRole('button', { name: t(button) }));
    await waitFor(() => expect(calls.length).toBeGreaterThan(before));
    enter(nameField(), ' dál');
    await to('/models');
    await act(async () => {
      fake.server.gate = undefined;
      release();
    });
  }

  it.each([
    { what: 'created', button: 'bar.saveDraft', publish: undefined },
    { what: 'created, its publish refused', button: 'bar.publish', publish: () => problem(422, 'MODEL_NOT_PUBLISHED') },
    {
      what: 'created, its publish met by a change',
      button: 'bar.publish',
      publish: () => problem(409, 'VERSION_CONFLICT'),
    },
  ])('$what: the typed text belongs to the new quiz, not to "new"', async ({ button, publish }) => {
    fake.server.publish = publish;
    await fill();
    await saveAndLeave(button);
    await waitFor(() => expect(keys()).toEqual(['alice-sub:quiz:new1']));
    expect(written('alice-sub:quiz:new1')).toMatchObject({ baseVersion: 1, body: { name: 'Nový dál' } });
    await to('/quizzes/new');
    await screen.findByRole('heading', { level: 1, name: t('create.title') });
    expect(offer()).toBeNull();
    await to('/quizzes/new1/edit');
    await screen.findByRole('button', { name: t('localDraft.restore') });
    expect(screen.queryByText(t('localDraft.outdated'))).toBeNull();
    await user().click(offer()!);
    await user().click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/quizzes/new1')).toHaveLength(1));
    expect(sent('PUT', '/api/quizzes/new1')[0]!.body).toMatchObject({
      name: 'Nový dál',
      version: 1,
      questions: [{ options: [{ itemId: 's1' }, { itemId: 's2' }] }],
    });
    // The save has ended too: nothing of this test is still running.
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
  });

  it.each(['not stored', 'stored'] as const)(
    'a create without an answer (%s): the text stays with "new"',
    async (how) => {
      await fill();
      fake.server.lose = how;
      await saveAndLeave('bar.saveDraft');
      await waitFor(() => expect(vi.mocked(showToast)).toHaveBeenCalled());
      // Has failed on CI with a record of "new1" too: the message says what wrote it (`kept`: a create that worked).
      const evidence = JSON.stringify({
        records: [...drafts.store!.data],
        creates: sent('POST', '/api/quizzes').length,
        toasts: vi.mocked(showToast).mock.calls,
      });
      expect(keys(), evidence).toEqual(['alice-sub:quiz:new']);
    },
  );

  it('a stored quiz: the text is offered over the saved version, without "it changed meanwhile"', async () => {
    await openStored();
    await saveAndLeave('bar.saveDraft');
    await waitFor(() => expect(written('alice-sub:quiz:q1')).toMatchObject({ baseVersion: 4 }));
    await to('/quizzes/q1/edit');
    await screen.findByRole('button', { name: t('localDraft.restore') });
    expect(screen.queryByText(t('localDraft.outdated'))).toBeNull();
  });

  it.each([
    { what: 'not stored', lose: 'not stored' as const, read: 0 },
    { what: 'with an unknown result', lose: 'stored' as const, read: 500 },
  ])('#638: after a save $what the focus is back on the pressed button', async ({ lose, read }) => {
    await openStored();
    fake.server.lose = lose;
    readStatus = read;
    let release!: () => void;
    fake.server.gate = new Promise((resolve) => (release = resolve));
    const save = screen.getByRole('button', { name: t('bar.saveDraft') });
    await user().click(save);
    await waitFor(() => expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(1));
    // A browser moves the focus of a disabled button to <body>; jsdom does not.
    (document.activeElement as HTMLElement).blur();
    await act(async () => release());
    await waitFor(() => expect(document.activeElement).toBe(save));
  });

  it('typed during a publish: the message says it is published and the later changes are not saved', async () => {
    fake.server.publish = () => json({ id: 'q1', state: 'published', version: 5 });
    await openStored();
    let release!: () => void;
    fake.server.gate = new Promise((resolve) => (release = resolve));
    await user().click(screen.getByRole('button', { name: t('bar.publish') }));
    await waitFor(() => expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(1));
    enter(nameField(), ' dál');
    await act(async () => {
      fake.server.gate = undefined;
      release();
    });
    await waitFor(() =>
      expect(vi.mocked(showToast).mock.calls.map(([toast]) => toast.title)).toEqual([t('toast.publishedEarlier')]),
    );
  });
});

describe('a create without an answer: the next save finds out what happened (#646)', () => {
  /** createQuiz as the server does it: the same key answers with what it stored first. */
  let held: Map<string, Record<string, unknown>>;
  /** What happens to the next creates: stored or not, their answer lost. */
  let lose: ('stored' | 'not stored')[];
  beforeEach(() => {
    held = new Map();
    lose = ['stored'];
    replies.create = () => {
      const call = sent('POST', '/api/quizzes').at(-1)!;
      const key = call.headers.get('Idempotency-Key')!;
      const fate = lose.shift();
      if (fate === 'not stored') throw new TypeError('Failed to fetch');
      if (!held.has(key)) held.set(key, createdQuiz('new1', call.body as Record<string, unknown>));
      stored = held.get(key)!;
      if (fate === 'stored') throw new TypeError('Failed to fetch');
      return json(held.get(key), 201);
    };
    replies.update = () =>
      json({ ...(stored as object), ...(sent('PUT', '/api/quizzes/new1')[0]!.body as object), version: 2 });
    window.history.replaceState(null, '', '/');
  });

  const nameField = () => field(t('basics.name')) as HTMLInputElement;
  const save = () => user().click(screen.getByRole('button', { name: t('bar.saveDraft') }));
  const posts = () => sent('POST', '/api/quizzes');
  const puts = () => sent('PUT', '/api/quizzes/new1').map((c) => c.body);

  async function fillAndSave() {
    await openNew();
    enter(nameField(), 'Nový');
    enter(field(t('basics.description')), 'Popis');
    enter(screen.getByRole('textbox', { name: t('card.text') }), 'Kolik?');
    enter(screen.getByRole('textbox', { name: t('choice.option', { n: 1 }) }), 'A');
    enter(screen.getByRole('textbox', { name: t('choice.option', { n: 2 }) }), 'B');
    await user().click(screen.getByRole('radio', { name: t('choice.correctSingle', { n: 1 }) }));
    await save();
    await screen.findByRole('alert');
  }

  it.each(['stored', 'not stored'] as const)(
    'changed text after a create that was %s: one quiz, the change is its edit',
    async (fate) => {
      lose = [fate];
      await fillAndSave();
      enter(nameField(), ' dál');
      await save();
      await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
      // The first request again, with its own key and content.
      expect(posts()[1]!.headers.get('Idempotency-Key')).toBe(posts()[0]!.headers.get('Idempotency-Key'));
      expect(posts()[1]!.body).toEqual(posts()[0]!.body);
      expect(posts()).toHaveLength(2);
      expect(puts()).toEqual([expect.objectContaining({ name: 'Nový dál', version: 1 })]);
    },
  );

  it('a repeat answered REQUEST_ALREADY_DONE: the made quiz is read and the change is its edit (#737)', async () => {
    await fillAndSave();
    enter(nameField(), ' dál');
    replies.create = () =>
      json({ type: 'x', title: 'x', status: 409, code: 'REQUEST_ALREADY_DONE', params: { id: 'new1' } }, 409);
    await save();
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
    expect(posts()).toHaveLength(2);
    expect(puts()).toEqual([expect.objectContaining({ name: 'Nový dál', version: 1 })]);
  });

  it('says it cannot be found out and creates nothing, as often as the author saves', async () => {
    lose = ['stored', 'not stored', 'not stored'];
    await fillAndSave();
    enter(nameField(), ' dál');
    await save();
    expect(await screen.findByText(t('createUnknown.text'))).toBeTruthy();
    // The title does not claim more than the text.
    expect(screen.getByText(t('left.saveUnknown'))).toBeTruthy();
    expect(screen.queryByText(t('saveFailed'))).toBeNull();
    await save();
    await waitFor(() => expect(posts()).toHaveLength(3));
    await save();
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
    expect(new Set(posts().map((c) => c.headers.get('Idempotency-Key'))).size).toBe(1);
    expect(puts()).toHaveLength(1);
    expect(held.size).toBe(1);
  });

  it('after a day the key is forgotten: it says so once, and the next save creates knowingly', async () => {
    await fillAndSave();
    enter(nameField(), ' dál');
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 25 * 60 * 60 * 1000);
    await save();
    expect(await screen.findByText(t('createStale.text'))).toBeTruthy();
    expect(posts()).toHaveLength(1);
    later.mockRestore();
    await save();
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]!.headers.get('Idempotency-Key')).not.toBe(posts()[0]!.headers.get('Idempotency-Key'));
    expect(posts()[1]!.body).toMatchObject({ name: 'Nový dál' });
  });

  it('the quiz was deleted meanwhile: it says so and stores nothing; the next save creates', async () => {
    await fillAndSave();
    enter(nameField(), ' dál');
    gone = true;
    await save();
    expect(await screen.findByText(t('createStale.text'))).toBeTruthy();
    expect(puts()).toEqual([]);
    expect(currentLocation()).toBe('/quizzes/new');
    held.clear();
    gone = false;
    await save();
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
    expect(posts().at(-1)!.body).toMatchObject({ name: 'Nový dál' });
  });

  it('the quiz was changed meanwhile: a conflict, the typed text stays', async () => {
    await fillAndSave();
    enter(nameField(), ' dál');
    // Late enough for the editor to be the quiz's by then.
    replies.update = () =>
      new Promise<Response>((resolve) =>
        setTimeout(() => resolve(problem(409, 'VERSION_CONFLICT')), 200),
      ) as unknown as Response;
    await save();
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    // The text is kept, and the dialog says so.
    expect(within(dialog).getByText(t('conflict.reloadNote'))).toBeTruthy();
    expect(written('alice-sub:quiz:new1')).toMatchObject({ kept: true });
    await user().click(screen.getByRole('button', { name: t('conflict.back') }));
    expect(nameField().value).toBe('Nový dál');
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
  });

  /** Dana changes the quiz after it was made: the replayed create still answers with version 1. */
  function changedByDana() {
    const create = replies.create!;
    replies.create = () => {
      const answer = create();
      stored = { ...(stored as object), name: 'Od Dany', version: 2 };
      return answer;
    };
    replies.update = () =>
      (sent('PUT', '/api/quizzes/new1')[0]!.body as { version: number }).version === 2
        ? json(stored)
        : problem(409, 'VERSION_CONFLICT');
  }

  it('changed by someone else since: the edit goes over version 1, the typed text stays', async () => {
    await fillAndSave();
    enter(nameField(), ' dál');
    changedByDana();
    await save();
    expect(await screen.findByRole('alertdialog', { name: t('conflict.title') })).toBeTruthy();
    expect(puts()).toEqual([expect.objectContaining({ version: 1 })]);
    await user().click(screen.getByRole('button', { name: t('conflict.back') }));
    expect(nameField().value).toBe('Nový dál');
  });

  it('left while the repeat runs: the text is kept for the found quiz, not for "new"', async () => {
    await fillAndSave();
    enter(nameField(), ' dál');
    changedByDana();
    let release!: () => void;
    const answered = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await fetchSpy(input, init);
      if (init?.method === 'POST') await answered;
      return response;
    });
    try {
      await save();
      await waitFor(() => expect(posts()).toHaveLength(2));
      cleanup();
      release();
      await waitFor(() => expect(puts()).toHaveLength(1));
      // Under "new" it would be offered there, and saving it would create the quiz again.
      await waitFor(() => expect(items()).toEqual(['alice-sub:quiz:new1']));
    } finally {
      vi.stubGlobal('fetch', fetchSpy);
    }
  });

  it('the edit of the found quiz has no answer either: the editor is on its edit page', async () => {
    await fillAndSave();
    enter(nameField(), ' dál');
    replies.update = () => {
      throw new TypeError('Failed to fetch');
    };
    await save();
    expect(await screen.findByText(t('notSaved.text'))).toBeTruthy();
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
    expect(nameField().value).toBe('Nový dál');
  });

  /** #1050: the edit answers after the form has moved to the found quiz. */
  it('the text saved over the found quiz leaves no draft of it behind (#1050)', async () => {
    await fillAndSave();
    enter(nameField(), ' dál');
    const update = replies.update;
    replies.update = () =>
      new Promise<Response>((resolve) => setTimeout(() => resolve(update()), 200)) as unknown as Response;
    await save();
    await waitFor(() => expect(puts()).toHaveLength(1));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
    await waitFor(() => expect(items()).toEqual([]));
  });

  it.each([
    ['the save works', 'bar.saveDraft', (): void => undefined, 2],
    ['the publish works', 'bar.publish', (): void => undefined, 3],
    ['the publish is refused', 'bar.publish', () => (replies.publish = () => problem(422, 'X')), 2],
    ['the publish meets a change', 'bar.publish', () => (replies.publish = () => problem(409, 'VERSION_CONFLICT')), 2],
  ] as const)(
    'typed over the found quiz, left, then %s: the typed text is kept (#1050)',
    async (_, button, how, version) => {
      await fillAndSave();
      enter(nameField(), ' dál');
      how();
      const update = replies.update;
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      replies.update = () => held.then(update) as unknown as Response;
      await user().click(screen.getByRole('button', { name: t(button) }));
      await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
      await waitFor(() => expect(puts()).toHaveLength(1));
      enter(nameField(), ' a víc');
      await act(async () => void (await goTo('/models')));
      await act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 100));
      });
      expect(written('alice-sub:quiz:new1')).toMatchObject({
        baseVersion: version,
        body: { name: 'Nový dál a víc' },
        kept: true,
      });
    },
  );

  /** #1050: the save is left while its create is on the way; `how` answers it then. */
  async function leftDuring(count: number, how: () => void, save_: () => unknown) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'POST') return fetchSpy(input, init);
      await held;
      return fetchSpy(input, init);
    });
    await save_();
    await act(async () => void (await goTo('/models')));
    vi.mocked(showToast).mockClear();
    how();
    await act(async () => {
      release();
      await giveUpSigningIn();
    });
    await waitFor(() => expect(posts()).toHaveLength(count));
    vi.stubGlobal('fetch', fetchSpy);
  }
  const refusedCreate = (status: number, code: string) => (): void => {
    replies.create = (): Response => problem(status, code);
  };

  it.each([
    ['a create already done, not named', refusedCreate(409, 'REQUEST_ALREADY_DONE'), false],
    ['a repeated create refused for being signed out', refusedCreate(401, 'UNAUTHENTICATED'), true],
    [
      'a repeated create, then signed out on the read',
      (): void => {
        readStatus = 401;
      },
      true,
    ],
  ] as const)('left, %s: not known (#1050)', async (_, how, repeated) => {
    if (repeated) await fillAndSave();
    else {
      await openNew();
      enter(nameField(), 'Nový');
      enter(field(t('basics.description')), 'Popis');
      enter(screen.getByRole('textbox', { name: t('card.text') }), 'Kolik?');
      enter(screen.getByRole('textbox', { name: t('choice.option', { n: 1 }) }), 'A');
      enter(screen.getByRole('textbox', { name: t('choice.option', { n: 2 }) }), 'B');
      await user().click(screen.getByRole('radio', { name: t('choice.correctSingle', { n: 1 }) }));
    }
    await leftDuring(repeated ? 2 : 1, how, save);
    expect(vi.mocked(showToast).mock.calls.map(([toast]) => toast.title)).toEqual([t('left.saveUnknown')]);
  });

  async function reopen() {
    cleanup();
    calls = [];
    await openNew();
    await user().click(await screen.findByRole('button', { name: t('localDraft.restore') }));
    await waitFor(() => expect(nameField().value).toBe('Nový dál'));
  }

  it('reloaded in between: the restored draft still knows the open create', async () => {
    await fillAndSave();
    enter(nameField(), ' dál');
    await reopen();
    await save();
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
    expect(posts()[0]!.headers.get('Idempotency-Key')).toBe([...held.keys()][0]);
    expect(puts()).toEqual([expect.objectContaining({ name: 'Nový dál' })]);
    await waitFor(() => expect(drafts.store!.data.size).toBe(0));
  });

  it('left while the create runs and opened again: the restored text is stored in that quiz', async () => {
    lose = [];
    let release!: () => void;
    const answered = new Promise<void>((resolve) => (release = resolve));
    let first = true;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await fetchSpy(input, init);
      if (init?.method === 'POST' && first) {
        first = false;
        await answered;
      }
      return response;
    });
    try {
      await openNew();
      enter(nameField(), 'Nový');
      enter(field(t('basics.description')), 'Popis');
      enter(screen.getByRole('textbox', { name: t('card.text') }), 'Kolik?');
      enter(screen.getByRole('textbox', { name: t('choice.option', { n: 1 }) }), 'A');
      enter(screen.getByRole('textbox', { name: t('choice.option', { n: 2 }) }), 'B');
      await user().click(screen.getByRole('radio', { name: t('choice.correctSingle', { n: 1 }) }));
      await save();
      await waitFor(() => expect(posts()).toHaveLength(1));
      enter(nameField(), ' dál');
      await act(async () => void (await goTo('/models')));
      await act(async () => void (await goTo('/quizzes/new')));
      await user().click(await screen.findByRole('button', { name: t('localDraft.restore') }));
      await act(async () => release());
      await save();
      await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
      expect(posts()[1]!.headers.get('Idempotency-Key')).toBe(posts()[0]!.headers.get('Idempotency-Key'));
      expect(puts()).toEqual([expect.objectContaining({ name: 'Nový dál' })]);
      expect(held.size).toBe(1);
    } finally {
      vi.stubGlobal('fetch', fetchSpy);
    }
  });
});

describe('the browser’s Back leaving the quiz editor (NAV-006)', () => {
  it('asks; staying keeps the form, leaving goes back', async () => {
    await openStored(storedQuiz([single]), async () => {
      render(browserRemote(i18n, '/quizzes'));
      await act(async () => void (await goTo('/quizzes/q1/edit')));
    });
    const name = field(t('basics.name')) as HTMLInputElement;
    enter(name, ' II');
    const changed = name.value;
    await browserStep(-1);
    const u = user();
    const dialog = () => screen.findByRole('alertdialog', { name: t('leave.title') });
    await u.click(within(await dialog()).getByRole('button', { name: t('leave.stay') }));
    expect(currentLocation()).toBe('/quizzes/q1/edit');
    expect(window.location.pathname).toBe('/quizzes/q1/edit');
    expect(name.value).toBe(changed);

    await browserStep(-1);
    await u.click(within(await dialog()).getByRole('button', { name: t('leave.leave') }));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes'));
    expect(window.location.pathname).toBe('/quizzes');
  });
});

describe('the quiet check (#867, #994)', () => {
  const panel = () => within(screen.getByRole('region', { name: t('check.title') }));
  const toggle = () => panel().getByRole('button', { name: t('check.list') });
  const blank = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ ...single, questionId: `b${i}`, questionText: '' }));

  const remaining = () => panel().getByText(new RegExp(`^${t('check.remaining')}`)).textContent;

  it('#994: a new quiz says neutrally what is left, each word leading to its field; nothing is marked wrong', async () => {
    await openNew();
    const words = [t('check.todo.name'), t('check.todo.description'), t('check.todo.question', { n: 1 })];
    expect(remaining()).toBe(`${t('check.remaining')} ${words.join(', ')}`);
    expect(panel().queryByRole('button', { name: t('check.list') })).toBeNull();
    expect(screen.queryByRole('img', { name: t('outline.fault') })).toBeNull();
    // Each unfilled row says so in its name: the name and the settings, and the question.
    expect(screen.getAllByRole('img', { name: t('outline.unfilled') })).toHaveLength(2);
    await user().click(panel().getByRole('button', { name: words[1] }));
    expect(document.activeElement).toBe(field(t('basics.description')));
  });

  it('#994: after a refused publish what is missing is counted and marked, and the list stays closed', async () => {
    await openStored(storedQuiz(blank(6)));
    expect(screen.queryByRole('img', { name: t('outline.fault') })).toBeNull();
    enter(field(t('basics.name')), ' II');
    await user().click(screen.getByRole('button', { name: t('bar.publish') }));
    const notice = await screen.findByText(t('blocked.titlePublish'));
    await waitFor(() => expect(document.activeElement).toBe(noticeBox(notice)));
    expect(screen.getAllByRole('img', { name: t('outline.fault') })).toHaveLength(6);
    expect(panel().getByRole('status').textContent).toBe(t('check.summary', { errors: 0, warnings: 6 }));
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    await user().click(toggle());
    await user().click(panel().getByRole('button', { name: /chybějící text otázky 6×/ }));
    expect(panel().getAllByRole('button', { name: t('check.goTo') })).toHaveLength(6);
  });

  it('a check of models that could not be finished is said also while the list is closed', async () => {
    modelStatus = 500;
    const question = { questionId: 't1', type: 'TEXTURE_CLICK', questionText: '', points: 1, modelId: 'm1' };
    await openStored(
      storedQuiz([...blank(6), { ...question, textureId: 'x', key: { type: 'TEXTURE_CLICK', areaColor: '#ff0000' } }]),
    );
    await waitFor(() => expect(panel().getByText(t('check.modelsUnknown'))).toBeTruthy());
    // Not a passed check: a reader does not hear "V pořádku" before it.
    const line = panel().getByText(t('check.modelsUnknown')).closest('li')!;
    expect(line.textContent).toContain(t('check.severity.info'));
    expect(line.textContent).not.toContain(t('check.severity.ok'));
  });

  it('with errors the line says only the errors', () => {
    expect(t('check.summary', { errors: 2, warnings: 0 })).toBe('2 chyby brání uložení');
    expect(t('check.summary', { errors: 0, warnings: 0 })).toBe('Bez chyb');
    expect(t('check.summary', { errors: 1, warnings: 1 })).toBe('1 chyba brání uložení · 1 věc brání publikování');
  });

  it('the summary of a refused publish says each sentence once and leads to the rest in the whole list', async () => {
    const options = [
      { itemId: 'a', text: '' },
      { itemId: 'b', text: '' },
    ];
    await openStored(storedQuiz(blank(6).map((q) => ({ ...q, options: options.map((o) => ({ ...o })) }))));
    enter(field(t('basics.name')), ' II');
    await user().click(screen.getByRole('button', { name: t('bar.publish') }));
    const notice = noticeBox(await screen.findByText(t('blocked.titlePublish')));
    const said = within(notice)
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(new Set(said).size).toBe(said.length);
    expect(said).toHaveLength(6);
    expect(said.at(-1)).toBe(t('blocked.more', { count: 13 }));
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    await user().click(within(notice).getByRole('button', { name: t('blocked.more', { count: 13 }) }));
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(toggle());
  });
});

describe('the outline (QZ-052)', () => {
  beforeEach(() => window.localStorage.removeItem('mish.quizzes.editorWhole'));

  const second = { ...single, questionId: 'k2', questionText: 'Co je na obrázku?', points: 1 };
  const outline = () => within(screen.getByRole('navigation', { name: t('questions.title') }));
  const rows = () => outline().getAllByRole('listitem');
  const row = (n: number) => within(rows()[n]!).getAllByRole('button')[0]!;
  const texts = () => screen.queryAllByRole<HTMLTextAreaElement>('textbox', { name: t('card.text') });
  const name = () => screen.queryByRole('textbox', { name: new RegExp(`^${t('basics.name')}`) });
  const fromRow = async (n: number, item: string | RegExp) => {
    const u = user();
    await u.click(screen.getByRole('button', { name: t('outline.menuOf', { n }) }));
    await u.click(await screen.findByRole('menuitem', { name: item }));
  };
  const two = () => openStored(storedQuiz([single, second]));

  it('one question at a time: the name and the settings first, then the chosen one alone', async () => {
    await two();
    const u = user();
    expect(rows().map((r) => r.textContent?.trim())).toEqual([
      t('basics.title'),
      `1 ${single.questionText}  ${t('outline.points', { points: 2 })}`,
      `2 ${second.questionText}  ${t('outline.points', { points: 1 })}`,
    ]);
    expect(texts()).toHaveLength(0);
    enter(name()!, ' II');

    await u.click(row(2));
    expect(row(2).getAttribute('aria-current')).toBe('true');
    expect(document.activeElement).toBe(row(2));
    expect(texts().map((e) => e.value)).toEqual([second.questionText]);
    expect(name()).toBeNull();
    // The name of the quiz stays in sight, and what was typed is not lost by switching.
    expect(screen.getByText('Kosti stehna II')).toBeTruthy();
    enter(texts()[0]!, ' Víc.');

    await u.click(screen.getByRole('button', { name: t('steps.previousOf', { name: t('card.label', { n: 1 }) }) }));
    expect(texts().map((e) => e.value)).toEqual([single.questionText]);
    await u.click(screen.getByRole('button', { name: t('steps.previousOf', { name: t('basics.title') }) }));
    expect((name() as HTMLInputElement).value).toBe('Kosti stehna II');
    await u.click(row(2));
    expect(texts()[0]!.value).toBe(`${second.questionText} Víc.`);
  });

  it('a deletion from a card of a wide window says where its way back is', async () => {
    await two();
    const u = user();
    await u.click(row(2));
    await fromMenu(u, 2, t('card.remove'));
    await waitFor(() =>
      expect(screen.getByText(`${t('announce.removed', { n: 2 })} ${t('announce.wayBack')}`)).toBeTruthy(),
    );
    expect(document.activeElement?.tagName).toBe('H3');
  });

  it('the choice of one question at a time is stored again', async () => {
    await two();
    const u = user();
    await u.click(screen.getByRole('button', { name: t('outline.whole') }));
    await u.click(screen.getByRole('button', { name: t('outline.byQuestion') }));
    expect(window.localStorage.getItem('mish.quizzes.editorWhole')).toBe('0');
  });

  it('a finding about the name or a setting leads from a question to the settings', async () => {
    await openStored(storedQuiz([single], { name: '' }));
    const u = user();
    await u.click(row(1));
    expect(name()).toBeNull();
    await u.click(screen.getByRole('button', { name: t('check.todo.name') }));
    await waitFor(() => expect(document.activeElement).toBe(name()));
  });

  it('"Zahodit" leads from a question to the name', async () => {
    await drafts.store!.put('alice-sub:quiz:q1', {
      baseVersion: 3,
      savedAt: Date.now() + 1000,
      body: { ...fromQuiz(storedQuiz([single]) as never), name: 'Rozepsaný kvíz' },
    });
    await openStored();
    const u = user();
    const discard = await screen.findByRole('button', { name: t('localDraft.discard') });
    await u.click(row(1));
    expect(name()).toBeNull();
    await u.click(discard);
    await waitFor(() => expect(document.activeElement).toBe(name()));
  });

  it('where a fault and a warning meet, the row is marked with the fault', async () => {
    await openStored(
      storedQuiz([
        {
          questionId: 'k9',
          type: 'TEXTURE_CLICK',
          questionText: 'Kde?',
          points: 1,
          modelId: 'm2',
          textureId: 't1',
          key: { type: 'TEXTURE_CLICK', areaId: 'a-pol' },
        },
      ]),
    );
    // The model is a draft: a warning of the editor's own check. The server's refusal of the text is a fault.
    await waitFor(() => expect(within(row(1)).getByRole('img').getAttribute('aria-label')).toBe(t('outline.warning')));
    replies.update = () => problem(422, 'VALIDATION_FAILED', [{ pointer: '/questions/0/questionText', code: 'X' }]);
    await user().click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    await waitFor(() => expect(within(row(1)).getByRole('img').getAttribute('aria-label')).toBe(t('outline.fault')));
  });

  it('a quiz with 100 questions takes no more', async () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ ...single, questionId: `n${i}` }));
    await openStored(storedQuiz(many));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: t('questions.add.button') }).disabled).toBe(true);
  }, 30_000);

  it('the page moves to the chosen part only when its top is out of sight', async () => {
    await two();
    const u = user();
    const scroll = vi.fn();
    const proto = HTMLElement.prototype;
    const before = proto.scrollIntoView;
    proto.scrollIntoView = scroll;
    onTestFinished(() => void (proto.scrollIntoView = before));
    await u.click(row(2));
    expect(scroll).not.toHaveBeenCalled();
    await u.click(screen.getByRole('button', { name: t('outline.whole') }));
    await u.click(row(1));
    await waitFor(() => expect(scroll).toHaveBeenLastCalledWith({ block: 'start' }));
  });

  it('the whole quiz shows every question, and the choice is kept in the browser', async () => {
    await two();
    const u = user();
    await u.click(screen.getByRole('button', { name: t('outline.whole') }));
    expect(texts()).toHaveLength(2);
    expect(name()).toBeTruthy();
    expect(window.localStorage.getItem('mish.quizzes.editorWhole')).toBe('1');
    // The question the keyboard is in is the one the outline marks.
    await u.click(texts()[1]!);
    expect(row(2).getAttribute('aria-current')).toBe('true');
    await u.click(screen.getByRole('button', { name: t('outline.byQuestion') }));
    expect(texts().map((e) => e.value)).toEqual([second.questionText]);
  });

  it('adds, copies, moves and deletes from the outline; the way back stands at the row', async () => {
    await two();
    const u = user();
    await addQuestion(t('questions.types.OPEN_TEXT'));
    expect(rows()).toHaveLength(4);
    expect(document.activeElement?.textContent).toContain(t('card.label', { n: 3 }));

    await fromRow(1, t('card.duplicate'));
    expect(rows()).toHaveLength(5);
    expect(row(2).getAttribute('aria-current')).toBe('true');
    const order = () =>
      rows()
        .slice(1)
        .map((_, i) => row(i + 1).textContent?.replace(/^\d+ /, ''));
    const before = order();

    await fromRow(1, new RegExp(t('card.down')));
    expect(order()).toEqual([before[1], before[0], before[2], before[3]]);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: t('outline.menuOf', { n: 2 }) })),
    );
    await u.keyboard('{Alt>}{ArrowUp}{/Alt}');
    expect(order()).toEqual(before);

    await fromRow(3, t('card.remove'));
    // The menu runs its action in a task of its own, so the focus follows the row a moment later.
    const way = await waitFor(() => {
      const button = within(rows()[3]!).getByRole('button', { name: t('questions.undo') });
      expect(document.activeElement).toBe(button);
      return button;
    });
    await u.click(way);
    expect(order()).toEqual(before);
    expect(document.activeElement).toBe(row(3));

    await fromRow(3, t('card.remove'));
    await u.click(row(0));
    // Typing does not take the way back away (a deletion asks nothing), and what was typed stays.
    enter(name()!, '!');
    await u.click(screen.getByRole('button', { name: t('questions.undo') }));
    expect(order()).toEqual(before);
    await u.click(row(0));
    expect((name() as HTMLInputElement).value).toBe('Kosti stehna!');
    await fromRow(3, t('card.remove'));
    await addQuestion(t('questions.types.OPEN_TEXT'));
    expect(screen.queryByRole('button', { name: t('questions.undo') })).toBeNull();
  });

  it('a finding chooses its question, and a fault and a warning are part of the row’s name', async () => {
    await openStored(storedQuiz([single, { ...second, questionText: '' }]));
    const u = user();
    await u.click(screen.getByRole('button', { name: t('check.todo.question', { n: 2 }) }));
    expect(texts()).toHaveLength(1);
    expect(document.activeElement).toBe(texts()[0]);
    expect(row(2).getAttribute('aria-current')).toBe('true');
    await u.click(screen.getByRole('button', { name: t('bar.publish') }));
    await screen.findByText(t('blocked.titlePublish'));
    expect(within(row(2)).getByRole('img', { name: t('outline.fault') })).toBeTruthy();
    expect(within(row(1)).queryByRole('img')).toBeNull();
  });

  describe('in a narrow window', () => {
    let narrow = true;
    const listeners = new Set<() => void>();
    const widen = () =>
      act(() => {
        narrow = false;
        listeners.forEach((listener) => listener());
      });
    beforeEach(() => {
      narrow = true;
      listeners.clear();
      vi.stubGlobal('matchMedia', (media: string) => ({
        media,
        get matches() {
          return media === '(width < 64rem)' && narrow;
        },
        addEventListener: (_: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
      }));
      onTestFinished(() => {
        vi.unstubAllGlobals();
        vi.stubGlobal('fetch', fetchSpy);
      });
    });
    const toggle = () => document.querySelector<HTMLButtonElement>('[data-outline-toggle]')!;
    const panel = () => screen.queryByRole('dialog', { name: t('outline.title') });

    it('the panel closes with a choice, the keyboard on the heading of what was chosen', async () => {
      await two();
      const u = user();
      expect(toggle().textContent).toContain(t('basics.title'));
      await u.click(toggle());
      await screen.findByRole('dialog', { name: t('outline.title') });
      await u.click(row(2));
      await waitFor(() => expect(panel()).toBeNull());
      // A heading, not a field: a phone's keyboard does not open by itself.
      await waitFor(() => expect(document.activeElement?.tagName).toBe('H3'));
      expect(document.activeElement?.textContent).toContain(t('card.label', { n: 2 }));
      // The button that opens the panel again says the totals too, where a question is chosen.
      expect(toggle().textContent).toContain(
        `${t('card.label', { n: 2 })} · ${t('outline.questions', { count: 2 })} · ${t('outline.points', { points: 3 })}`,
      );
    });

    it('a deletion is taken back in the panel, or by the text once the panel is closed', async () => {
      await two();
      const u = user();
      await u.click(toggle());
      await screen.findByRole('dialog', { name: t('outline.title') });
      await fromRow(1, t('card.remove'));
      const way = await within(panel()!).findByRole('button', { name: t('questions.undo') });
      await waitFor(() => expect(document.activeElement).toBe(way));
      expect(within(panel()!).getByRole('status').textContent).toBe(t('announce.removed', { n: 1 }));
      await u.keyboard('{Escape}');
      await waitFor(() => expect(panel()).toBeNull());
      await u.click(screen.getByRole('button', { name: t('questions.undo') }));
      await u.click(toggle());
      expect(rows()).toHaveLength(3);
    });

    it('a panel left open does not come back by itself after a wide window', async () => {
      await two();
      const u = user();
      await u.click(toggle());
      await widen();
      expect(panel()).toBeNull();
      narrow = true;
      await act(() => listeners.forEach((listener) => listener()));
      expect(panel()).toBeNull();
    });
  });
});

describe('storing a draft keeps the author in the editor (QZ-090)', () => {
  const saveDraft = () => screen.getByRole('button', { name: t('bar.saveDraft') });
  const dirtyMark = () => screen.queryByText(`· ${t('bar.dirty')}`);

  beforeEach(() => void vi.mocked(showToast).mockClear());

  it('a new quiz takes its own address; the editor stays and the next save changes the same quiz', async () => {
    await openNew();
    enter(field(t('basics.name')), 'Femur');
    const name = field(t('basics.name'));
    const entries = window.history.length;

    // A second press while the create is on its way sends nothing.
    let answer!: () => void;
    const slow = new Promise<void>((resolve) => (answer = resolve));
    replies.create = () =>
      slow.then(() =>
        json(createdQuiz('new1', sent('POST', '/api/quizzes')[0]!.body as Record<string, unknown>), 201),
      ) as never;
    await user().dblClick(saveDraft());
    await act(async () => answer());
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
    await waitFor(() => expect(showToast).toHaveBeenCalled());
    expect(sent('POST', '/api/quizzes')).toHaveLength(1);
    expect(sent('PUT', '/api/quizzes/new1')).toHaveLength(0);
    expect(window.history.length).toBe(entries);
    // The same form, not one read again.
    expect(field(t('basics.name'))).toBe(name);
    expect(sent('GET', '/api/quizzes/new1/with-answers')).toHaveLength(0);
    expect(document.activeElement).toBe(saveDraft());
    expect(showToast).toHaveBeenLastCalledWith({ tone: 'success', title: t('toast.created') });
    expect(dirtyMark()).toBeNull();

    enter(field(t('basics.name')), ' 2');
    replies.update = () => json(createdQuiz('new1', { version: 2 }));
    await user().click(saveDraft());
    await waitFor(() => expect(sent('PUT', '/api/quizzes/new1')).toHaveLength(1));
    expect(sent('PUT', '/api/quizzes/new1')[0]!.body).toMatchObject({ name: 'Femur 2', version: 1 });
    await waitFor(() => expect(showToast).toHaveBeenLastCalledWith({ tone: 'success', title: t('toast.saved') }));
    expect(sent('POST', '/api/quizzes')).toHaveLength(1);
    await waitFor(() => expect(items()).toEqual([]));
  });

  it('a stored draft is saved again and again; nothing is asked on the way to its page', async () => {
    await openStored();
    const text = field(t('basics.name'));
    enter(text, ' a');
    await user().click(saveDraft());
    await waitFor(() => expect(showToast).toHaveBeenLastCalledWith({ tone: 'success', title: t('toast.saved') }));
    expect(currentLocation()).toBe('/quizzes/q1/edit');
    expect(dirtyMark()).toBeNull();
    await waitFor(() => expect(items()).toEqual([]));

    enter(field(t('basics.name')), 'b');
    replies.update = () => json({ ...(stored as object), version: 5 });
    await user().click(saveDraft());
    await waitFor(() => expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(2));
    expect(sent('PUT', '/api/quizzes/q1')[1]!.body).toMatchObject({ name: 'Kosti stehna ab', version: 4 });
    await waitFor(() => expect(dirtyMark()).toBeNull());
    expect(field(t('basics.name'))).toBe(text);
    await user().click(screen.getAllByRole('button', { name: t('bar.show') })[0]!);
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/q1'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it.each(['nothing is typed', 'text is typed'])(
    'a row keeps the keyboard when the save gives its item another id (%s meanwhile)',
    async (what) => {
      let answer!: () => void;
      const slow = new Promise<void>((resolve) => (answer = resolve));
      type Sent = { questions: { options: { itemId: string; text: string }[] }[] };
      replies.create = () =>
        slow.then(() => {
          const body = structuredClone(sent('POST', '/api/quizzes')[0]!.body) as Sent;
          body.questions[0]!.options.forEach((option, i) => (option.itemId = `server-${i}`));
          return json(createdQuiz('new1', body as unknown as Record<string, unknown>), 201);
        }) as never;
      await openNew();
      enter(field(t('basics.name')), 'Femur');
      await user().click(saveDraft());
      const second = field(t('choice.option', { n: 2 }));
      act(() => second.focus());
      if (what === 'text is typed') enter(second, 'Chocholík');
      await act(async () => answer());
      await waitFor(() => expect(currentLocation()).toBe('/quizzes/new1/edit'));
      await waitFor(() => expect(showToast).toHaveBeenCalled());
      expect(field(t('choice.option', { n: 2 }))).toBe(second);
      expect(document.activeElement).toBe(second);
    },
  );

  it('a question about leaving asked during the save goes on once it is stored', async () => {
    let answer!: () => void;
    const slow = new Promise<void>((resolve) => (answer = resolve));
    const usual = replies.update;
    replies.update = () => slow.then(usual) as never;
    await openStored();
    enter(field(t('basics.name')), ' a');
    await user().click(saveDraft());
    await user().click(screen.getAllByRole('button', { name: t('bar.cancel') })[0]!);
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
    await act(async () => answer());
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/q1'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('with something unsaved again, the bar offers to discard it', async () => {
    await openStored();
    enter(field(t('basics.name')), ' a');
    await user().click(saveDraft());
    await waitFor(() => expect(screen.getAllByRole('button', { name: t('bar.show') })[0]).toBeTruthy());
    enter(field(t('basics.name')), 'b');
    expect(screen.queryByRole('button', { name: t('bar.show') })).toBeNull();
    expect(screen.getAllByRole('button', { name: t('bar.cancel') })[0]).toBeTruthy();
  });
});

describe('QZ-094: "Vysvětlení v textu" of a question', () => {
  const choice = () => screen.findByRole<HTMLSelectElement>('combobox', { name: t('place.label') });
  const savedQuestion = async () => {
    await waitFor(() => expect(sent('PUT', '/api/quizzes/q1')).toHaveLength(1));
    return (sent('PUT', '/api/quizzes/q1')[0]!.body as { questions: Record<string, unknown>[] }).questions[0]!;
  };
  const save = () => user().click(screen.getByRole('button', { name: t('bar.saveDraft') }));

  it('offers the subchapters of the joined chapter and sends the chosen one; a copy keeps it', async () => {
    headers = [
      ['s-kost', 'Kosti <b>stehna</b>'],
      ['s-sval', 'Svaly'],
    ];
    await openStored();
    await waitFor(async () => expect((await choice()).disabled).toBe(false));
    const select = await choice();
    expect([...select.options].map((o) => o.text)).toEqual([t('place.none'), 'Kosti stehna', 'Svaly']);
    await user().selectOptions(select, 's-sval');
    await fromMenu(user(), 1, t('card.duplicate'));
    expect(screen.getAllByRole<HTMLSelectElement>('combobox', { name: t('place.label') }).map((s) => s.value)).toEqual([
      's-sval',
      's-sval',
    ]);
    await save();
    expect((await savedQuestion())['subchapterId']).toBe('s-sval');
  });

  it('says that a chosen subchapter is gone and lets it be dropped', async () => {
    headers = [['s-sval', 'Svaly']];
    await openStored(storedQuiz([{ ...single, subchapterId: 's-old' }]));
    expect(await screen.findByText(t('place.gone'))).toBeTruthy();
    expect(screen.getByText(t('check.placeGone', { n: 1 }))).toBeTruthy();
    // It stops nothing, so the summary of the check does not count it.
    expect(screen.getByText(t('check.summary', { errors: 0, warnings: 0 }))).toBeTruthy();
    const select = await choice();
    expect(select.value).toBe('s-old');
    await user().selectOptions(select, '');
    expect(screen.queryByText(t('place.gone'))).toBeNull();
    await save();
    expect(await savedQuestion()).not.toHaveProperty('subchapterId');
  });

  it('says why there is nothing to choose without a chapter', async () => {
    await openStored(storedQuiz([single], { chapterId: null, chapterName: null }));
    expect(screen.getByText(t('place.noChapter'))).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: t('place.label') })).toBeNull();
  });

  it('offers no subchapter without a name, and treats a chosen one that lost it like a gone one', async () => {
    headers = [
      ['s-empty', '<br>'],
      ['s-sval', 'Svaly'],
    ];
    await openStored(storedQuiz([{ ...single, subchapterId: 's-empty' }]));
    expect(await screen.findByText(t('place.gone'))).toBeTruthy();
    const select = await choice();
    expect([...select.options].map((o) => o.text)).toEqual([t('place.none'), t('place.goneOption'), 'Svaly']);
  });

  it('keeps the choice and says that it is loading, and lets it be removed meanwhile', async () => {
    chapterGate = new Promise(() => {});
    await openStored(storedQuiz([{ ...single, subchapterId: 's-sval' }]));
    const select = await choice();
    expect(select.value).toBe('s-sval');
    expect(select.selectedOptions[0]!.text).toBe(t('place.chosenLoading'));
    await user().selectOptions(select, '');
    await save();
    expect(await savedQuestion()).not.toHaveProperty('subchapterId');
  });

  it('says that the subchapters could not be loaded, keeps the choice and reads them again', async () => {
    headers = null;
    await openStored(storedQuiz([{ ...single, subchapterId: 's-sval' }]));
    expect(await screen.findByText(t('place.failed'))).toBeTruthy();
    expect((await choice()).selectedOptions[0]!.text).toBe(t('place.chosenFailed'));
    headers = [['s-sval', 'Svaly']];
    await user().click(screen.getByRole('button', { name: t('common.retry') }));
    await waitFor(async () => expect((await choice()).selectedOptions[0]!.text).toBe('Svaly'));
    expect(screen.queryByText(t('place.failed'))).toBeNull();
    await waitFor(async () => expect(document.activeElement).toBe(await choice()));
  });

  it('says that the chapter has no subchapters', async () => {
    headers = [];
    await openStored();
    expect(await screen.findByText(t('place.noSubchapters'))).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: t('place.label') })).toBeNull();
  });
});
