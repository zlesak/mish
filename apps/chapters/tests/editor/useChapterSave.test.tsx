// @vitest-environment jsdom
// The editor's save on its own (#552): what is sent and in which order, what becomes of edits made meanwhile, and which
// states of the save stay side by side.
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LostSave, OpenCreate } from '@mish/api-client';
import type { Chapter, ChapterInput } from '@mish/api-client/chapters';
import type { ChapterContent } from '@mish/content';
import { SessionUserChangedError } from '@mish/auth';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { draftKey, type DraftRecord, type DraftStore } from '@mish/ui/local-draft';
import { showToast } from '@mish/ui/toast';
import { DEFAULT_CHOICE } from '../../src/access/publish-choice';
import type { EditorCheck, EditorFinding } from '../../src/editor/findings';
import { useChapterDraft } from '../../src/editor/useChapterDraft';
import { useChapterSave } from '../../src/editor/useChapterSave';
import { fakeAuth, tokensFor } from '../auth';
import { events, loadI18n, testQueryClient } from '../render';

vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));
// jsdom has no IndexedDB: a memory store, the same interface.
const drafts = vi.hoisted(() => ({ store: null as DraftStore | null, renew: () => {} }));
vi.mock('@mish/ui/local-draft', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mish/ui/local-draft')>();
  drafts.renew = () => void (drafts.store = actual.createMemoryStore());
  drafts.renew();
  return { ...actual, useLocalDraft: (o: object) => actual.useLocalDraft({ ...o, store: drafts.store! } as never) };
});

/** The copy this page wrote for an item: under a key of its own (#1080). */
const written = (key: string) =>
  [...(drafts.store as DraftStore & { data: Map<string, DraftRecord> }).data].find(([at]) =>
    at.startsWith(`${key}~@`),
  )?.[1];

const content: ChapterContent = { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Text.' } }] };
const stored: Chapter = {
  id: 'c1',
  name: 'Kost',
  version: 1,
  state: 'draft',
  content,
  mainModelId: 'femur',
  subchapterModels: [],
  mainAreas: [],
};

/** What the server answers a request with, by "METHOD path"; anything else succeeds. */
let answers: Record<string, () => Response | Promise<Response>>;
let requests: { line: string; key: string | null; body: Record<string, unknown> }[];
let server: Chapter;
const json = (body: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const problem = (status: number, code: string) => json({ status, code, title: code }, status);
const lost = (): never => {
  throw new TypeError('Failed to fetch');
};
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const line = `${init?.method ?? 'GET'} ${url.pathname}`;
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
  requests.push({ line, key: new Headers(init?.headers).get('Idempotency-Key'), body });
  const answer = answers[line];
  if (answer) return answer();
  if (line === 'POST /api/chapters') return json({ ...body, id: 'new1', version: 1, state: 'draft' }, 201);
  if (line === 'DELETE /api/chapters/c1') return json(null, 204);
  if (line === 'PUT /api/chapters/c1') server = { ...server, ...body, version: server.version! + 1 };
  if (line === 'POST /api/chapters/c1/publish') return json({ chapter: server, warnings: [] });
  return json(server);
});
const lines = () => requests.map((r) => r.line);
const gated = (answer: () => Response | Promise<Response>) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  return { answer: () => gate.then(answer), release: () => release() };
};
const saved = () => {
  server = { ...server, ...requests.at(-1)!.body, version: 2 } as Chapter;
  return json(server);
};

let i18n: I18n;
const t = (key: string) => i18n.t(`chapters:${key}`);
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
});
beforeEach(() => {
  answers = {};
  requests = [];
  server = stored;
  drafts.renew();
  vi.mocked(showToast).mockClear();
});
afterEach(() => cleanup());

const setOpen = vi.fn();
const onAskReaders = vi.fn();
const onStay = vi.fn();
const onCreated = vi.fn();
let findings: EditorFinding[];

/** The hook over the real form state and a fake rich-text editor; the editor's own check is `findings`. */
function save({ isNew = false, published = false, typed = async () => content, lostPictures = (): number => 0 } = {}) {
  const chapter: Chapter | undefined = isNew ? undefined : published ? { ...stored, state: 'published' } : stored;
  findings = [];
  const client = testQueryClient();
  const unknownRef = { current: undefined as number | undefined };
  const lostRef = { current: undefined as LostSave<Chapter> | undefined };
  const createRef = { current: undefined as OpenCreate<ChapterInput> | undefined };
  const view = renderHook(
    () => {
      const setRefused = () => {};
      const form = useChapterDraft({ chapter, restored: undefined, onRevised: () => {} });
      const hook = useChapterSave({
        chapter,
        basePath: '/chapters',
        events,
        form,
        check: (latest): EditorCheck => ({ findings, content: latest }),
        areasReady: true,
        choice: DEFAULT_CHOICE,
        covered: false,
        setOpen,
        onAskReaders,
        setRefused,
        editorRef: { current: { save: typed, lostPictures } as never },
        blockedRef: { current: null },
        restored: false,
        stayed: false,
        onRestore: () => {},
        onStay,
        onCreated,
        unknownRef,
        lostRef,
        createRef,
      });
      return { form, hook };
    },
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <I18nextProvider i18n={i18n}>
          <QueryClientProvider client={client}>
            <MemoryRouter>{children}</MemoryRouter>
          </QueryClientProvider>
        </I18nextProvider>
      ),
    },
  );
  if (!chapter)
    act(() => {
      view.result.current.form.typeName('Femur');
      view.result.current.form.chooseMainModel('femur', () => '');
    });
  const hook = () => view.result.current.hook;
  const rename = (name: string) => act(() => view.result.current.form.typeName(name));
  /** Starts a write; `end` waits for it. */
  const start = async (write: () => Promise<unknown>) => {
    let running!: Promise<unknown>;
    await act(async () => {
      running = write();
    });
    return { end: () => act(async () => void (await running)) };
  };
  const run = async (write: () => Promise<unknown>) => (await start(write)).end();
  return { view, hook, rename, start, run, form: () => view.result.current.form };
}
/** The local draft is written only once the editor has looked for an older one. */
const looked = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const titles = () => vi.mocked(showToast).mock.calls.map(([toast]) => toast.title);

describe('useChapterSave', () => {
  it('saves and leaves: the form as it is in one write, with the version it was read in', async () => {
    const s = save();
    s.rename('  Kost II ');
    await s.run(() => s.hook().requestSave('draft'));
    expect(lines()).toEqual(['PUT /api/chapters/c1']);
    expect(requests[0]!.body).toMatchObject({ name: 'Kost II', version: 1 });
    expect(titles()).toEqual([t('editor.toast.saved')]);
  });

  it('#881: two presses while the editor still stores a picture save once', async () => {
    let stored!: () => void;
    const picture = new Promise<ChapterContent>((resolve) => (stored = () => resolve(content)));
    const s = save({ typed: () => picture });
    s.rename('Kost II');
    const first = await s.start(() => s.hook().requestSave('draft'));
    const second = await s.start(() => s.hook().requestSave('draft'));
    stored();
    await first.end();
    await second.end();
    expect(lines()).toEqual(['PUT /api/chapters/c1']);
  });

  it('CH-033: a picture lost before a second press, while another is still stored, stops that press too', async () => {
    const { answer: typed, release } = gated(() => content as never);
    let lost = 0;
    const { hook, rename, start } = save({ typed: typed as never, lostPictures: () => lost });
    rename('Femur II');
    const first = await start(() => hook().requestSave('draft'));
    lost = 1;
    const second = await start(() => hook().requestSave('draft'));
    release();
    await first.end();
    await second.end();
    expect(lines()).not.toContain('PUT /api/chapters/c1');
    expect(hook().state.picturesLost).toBe(1);
    // Told: the next one saves.
    await act(async () => void (await hook().requestSave('draft')));
    expect(lines().filter((line) => line === 'PUT /api/chapters/c1')).toHaveLength(1);
  });

  it('edits made while the save runs stay unsaved, and the editor stays', async () => {
    const s = save();
    const { answer, release } = gated(saved);
    answers['PUT /api/chapters/c1'] = answer;
    s.rename('Kost II');
    const running = await s.start(() => s.hook().requestSave('draft'));
    await waitFor(() => expect(s.hook().saving).toBe('draft'));
    expect(s.hook().dirty).toBe(false);
    s.rename('Kost III');
    release();
    await running.end();
    expect(requests[0]!.body['name']).toBe('Kost II');
    expect(onStay).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Kost II', version: 2 }));
    expect(s.hook().saving).toBeNull();
    expect(s.hook().dirty).toBe(true);
    expect(titles()).toEqual([t('editor.toast.savedEarlier')]);
  });

  it('publishes a draft after asking for its readers: the content first, then the publish of the new version', async () => {
    const s = save();
    await s.run(() => s.hook().requestSave('publish'));
    expect(onAskReaders).toHaveBeenCalled();
    expect(requests).toEqual([]);
    await s.run(() => s.hook().publish(content));
    expect(lines()).toEqual(['PUT /api/chapters/c1', 'POST /api/chapters/c1/publish']);
    expect(requests[1]!.body['version']).toBe(2);
    expect(titles()).toEqual([t('editor.toast.published')]);
  });

  it('a refused publish is repeated after a new save, which takes back the notice only', async () => {
    const s = save();
    answers['POST /api/chapters/c1/publish'] = () => problem(422, 'MODEL_NOT_PUBLISHED');
    await s.run(() => s.hook().publish(content));
    const { refusal, publishFailure } = s.hook().state;
    expect(refusal).not.toBeNull();
    expect(publishFailure).toEqual({ problem: refusal });
    answers['PUT /api/chapters/c1'] = () => problem(500, 'INTERNAL_ERROR');
    await s.run(() => s.hook().requestSave('draft'));
    expect(s.hook().state.publishFailure).toBeUndefined();
    expect(s.hook().state.refusal).toBe(refusal);
    act(() => s.hook().forgetRefusal());
    expect(s.hook().state.refusal).toBeNull();
  });

  it('CH-075: a publish refused for unpublished models keeps which ones they are', async () => {
    const s = save();
    const models = [{ id: 'm1', name: 'Lebka' }];
    answers['POST /api/chapters/c1/publish'] = () =>
      new Response(JSON.stringify({ status: 422, code: 'MODEL_NOT_PUBLISHED', title: 'x', params: { models } }), {
        status: 422,
        headers: { 'Content-Type': 'application/problem+json' },
      });
    await s.run(() => s.hook().publish(content));
    expect(s.hook().state.publishFailure?.models).toEqual(models);
  });

  it('a blocked save stays beside a failed delete, until a check passes', async () => {
    const s = save();
    findings = [{ severity: 'error', code: 'CHAPTER_TITLE_EMPTY' } as EditorFinding];
    await s.run(() => s.hook().requestSave('draft'));
    expect(s.hook().blocked).toBe(true);
    expect(requests).toEqual([]);
    answers['DELETE /api/chapters/c1'] = () => problem(500, 'INTERNAL_ERROR');
    await s.run(() => s.hook().remove());
    expect(s.hook().blocked).toBe(true);
    expect(s.hook().failure?.of).toBe('delete-unknown');
    // "Smazat" pressed again: what the delete failed with is no longer said.
    act(() => s.hook().forgetFailure());
    expect(s.hook().failure).toBeNull();
    expect(s.hook().blocked).toBe(true);
    // A check that passes unblocks, also when nothing is saved yet (the publish dialog asks first).
    findings = [];
    await s.run(() => s.hook().requestSave('publish'));
    expect(s.hook().blocked).toBe(false);
  });

  it('a save the server refuses with findings blocks, and the next save takes its failure back', async () => {
    const s = save();
    answers['PUT /api/chapters/c1'] = () =>
      json(
        { status: 422, code: 'VALIDATION_FAILED', errors: [{ pointer: '/name', code: 'CHAPTER_TITLE_EMPTY' }] },
        422,
      );
    await s.run(() => s.hook().requestSave('draft'));
    expect(s.hook().blocked).toBe(true);
    expect(s.hook().failure?.of).toBe('save');
    findings = [{ severity: 'error', code: 'CHAPTER_TITLE_EMPTY' } as EditorFinding];
    await s.run(() => s.hook().requestSave('draft'));
    expect(s.hook().failure).toBeNull();
    expect(s.hook().blocked).toBe(true);
  });

  it('a delete on its way is no unsaved work, and a save that failed under its dialog is still said meanwhile', async () => {
    const s = save();
    answers['PUT /api/chapters/c1'] = () => problem(500, 'INTERNAL_ERROR');
    const { answer, release } = gated(() => json(null, 204));
    answers['DELETE /api/chapters/c1'] = answer;
    s.rename('Kost II');
    await s.run(() => s.hook().requestSave('draft'));
    const running = await s.start(() => s.hook().remove());
    expect(s.hook().saving).toBe('delete');
    expect(s.hook().sending).toBe(false);
    expect(s.hook().failure?.of).toBe('save');
    release();
    await running.end();
    expect(titles()).toEqual([i18n.t('chapters:editor.toast.deleted', { name: 'Kost' })]);
  });

  it('a save without an answer reads the chapter; not stored, it is a failure of the save', async () => {
    const s = save();
    answers['PUT /api/chapters/c1'] = lost;
    s.rename('Kost II');
    await s.run(() => s.hook().requestSave('draft'));
    expect(lines()).toEqual(['PUT /api/chapters/c1', 'GET /api/chapters/c1']);
    expect(s.hook().failure?.of).toBe('save');
    expect(s.hook().dirty).toBe(true);
  });

  it('a publish without an answer is a conflict of the publish, and the next save reads the chapter first', async () => {
    const s = save();
    answers['POST /api/chapters/c1/publish'] = lost;
    answers['GET /api/chapters/c1'] = lost;
    await s.run(() => s.hook().publish(content));
    expect(s.hook().state.conflict).toEqual({ about: 'publish', unknown: true });
    expect(setOpen).toHaveBeenLastCalledWith('conflict');
    requests = [];
    delete answers['GET /api/chapters/c1'];
    await s.run(() => s.hook().requestSave('draft'));
    expect(lines().slice(0, 2)).toEqual(['GET /api/chapters/c1', 'PUT /api/chapters/c1']);
  });

  it('someone else’s change is a conflict, with the typed text kept in the browser', async () => {
    const s = save();
    answers['PUT /api/chapters/c1'] = () => problem(409, 'VERSION_CONFLICT');
    s.rename('Kost II');
    await s.run(() => s.hook().requestSave('draft'));
    expect(s.hook().state.conflict).toEqual({ about: 'write', moved: false, kept: true });
    expect(s.hook().returnsTo()).toBe('draft');
    act(() => s.hook().showDifferences(true));
    expect(s.hook().state.differencesShown).toBe(true);
    await s.run(() => s.hook().openConflict());
    expect(s.hook().state.differencesShown).toBe(false);
  });

  it('the focus returns to a button a published chapter has, also after the leave question saved it', async () => {
    const s = save({ published: true });
    await s.run(() => s.hook().requestSave('draft'));
    expect(s.hook().returnsTo()).toBe('main');
  });

  it('a create without an answer is repeated under its key, and the newer text written over what it made', async () => {
    const s = save({ isNew: true });
    answers['POST /api/chapters'] = lost;
    await s.run(() => s.hook().requestSave('draft'));
    const first = requests.filter((r) => r.line === 'POST /api/chapters');
    expect(s.hook().failure?.of).toBe('save');
    s.rename('Femur 2');
    requests = [];
    answers['POST /api/chapters'] = () => json({ ...first[0]!.body, id: 'c1', version: 1, state: 'draft' }, 201);
    server = { ...stored, ...first[0]!.body } as Chapter;
    await s.run(() => s.hook().requestSave('draft'));
    expect(lines()).toEqual(['POST /api/chapters', 'GET /api/chapters/c1', 'PUT /api/chapters/c1']);
    expect(requests[0]!.key).toBe(first[0]!.key);
    expect(requests[0]!.body['name']).toBe('Femur');
    expect(requests[2]!.body).toMatchObject({ name: 'Femur 2', version: 1 });
    expect(onCreated).toHaveBeenCalledWith('c1');
  });

  it('a save that ends after the editor was left says what became of it, and moves nobody', async () => {
    const s = save();
    const { answer, release } = gated(() => problem(409, 'VERSION_CONFLICT'));
    answers['PUT /api/chapters/c1'] = answer;
    s.rename('Kost II');
    const running = await s.start(() => s.hook().requestSave('draft'));
    await waitFor(() => expect(lines()).toHaveLength(1));
    setOpen.mockClear();
    s.view.unmount();
    release();
    await running.end();
    expect(titles()).toEqual([t('editor.left.saveConflict')]);
    expect(setOpen).not.toHaveBeenCalled();
  });

  it('stores the document it sends before the answer, not the one the form still holds', async () => {
    const s = save();
    const { answer, release } = gated(saved);
    answers['PUT /api/chapters/c1'] = answer;
    await looked();
    s.rename('Kost II');
    const newer: ChapterContent = { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Novější text.' } }] };
    const running = await s.start(() => s.hook().publish(newer));
    const copy = written(draftKey('alice-sub', 'chapter', 'c1'));
    expect(copy?.body).toMatchObject({ content: newer });
    release();
    await running.end();
  });

  it('keeps the open create with the text before the create request is answered', async () => {
    const s = save({ isNew: true });
    const { answer, release } = gated(() => json({ ...requests.at(-1)!.body, id: 'new1', version: 1 }, 201));
    answers['POST /api/chapters'] = answer;
    await looked();
    const running = await s.start(() => s.hook().requestSave('draft'));
    await waitFor(() => expect(lines()).toEqual(['POST /api/chapters']));
    const copy = written(draftKey('alice-sub', 'chapter'));
    expect(copy).toMatchObject({ kept: true, create: { key: requests[0]!.key } });
    release();
    await running.end();
  });

  it('a delete takes the text kept in the browser with it, also an offered one', async () => {
    const key = draftKey('alice-sub', 'chapter', 'c1');
    await drafts.store!.put(key, {
      baseVersion: 1,
      savedAt: Date.now() - 1000,
      body: { name: 'Starší', description: '', mainModelId: 'femur', subModels: {}, mainAreas: {}, content },
    });
    const s = save();
    await waitFor(async () => expect(await drafts.store!.keys()).toEqual([expect.stringContaining(`${key}~`)]));
    await s.run(() => s.hook().remove());
    expect(lines()).toContain('DELETE /api/chapters/c1');
    await waitFor(async () => expect(await drafts.store!.keys()).toEqual([]));
  });
});

describe('useChapterSave: one save at a time', () => {
  it('a second press while the save runs sends nothing', async () => {
    const s = save();
    const { answer, release } = gated(saved);
    answers['PUT /api/chapters/c1'] = answer;
    s.rename('Kost II');
    const first = await s.start(() => s.hook().requestSave('draft'));
    const second = await s.start(() => s.hook().requestSave('draft'));
    release();
    await first.end();
    await second.end();
    expect(lines()).toEqual(['PUT /api/chapters/c1']);
  });

  it('the publish confirmed twice publishes once', async () => {
    const s = save();
    s.rename('Kost II');
    await s.run(() => Promise.all([s.hook().publish(content), s.hook().publish(content)]));
    expect(lines()).toEqual(['PUT /api/chapters/c1', 'POST /api/chapters/c1/publish']);
  });

  it('the next press after a failed save sends again', async () => {
    const s = save();
    answers['PUT /api/chapters/c1'] = () => problem(403, 'NOT_PERMITTED');
    s.rename('Kost II');
    await s.run(() => s.hook().requestSave('draft'));
    delete answers['PUT /api/chapters/c1'];
    await s.run(() => s.hook().requestSave('draft'));
    expect(lines()).toEqual(['PUT /api/chapters/c1', 'PUT /api/chapters/c1']);
  });
});

describe('useChapterSave: the answer comes after the editor was left', () => {
  const another = (): never => {
    throw new SessionUserChangedError();
  };

  it.each([
    ['no answer', lost, 'editor.left.saveUnknown'],
    ['a refusal', () => problem(403, 'NOT_PERMITTED'), 'editor.left.notSaved'],
    ['a version conflict', () => problem(409, 'VERSION_CONFLICT'), 'editor.left.saveConflict'],
    ['another person signed in', another, 'editor.left.saveUnknown'],
  ])('%s: said, and the text is kept', async (_, outcome, key) => {
    const s = save();
    const { answer, release } = gated(outcome);
    answers['PUT /api/chapters/c1'] = answer;
    answers['GET /api/chapters/c1'] = lost;
    await looked();
    s.rename('Kost II');
    const running = await s.start(() => s.hook().requestSave('draft'));
    await waitFor(() => expect(lines()).toHaveLength(1));
    s.view.unmount();
    release();
    await running.end();
    expect(vi.mocked(showToast).mock.calls.at(-1)![0]).toMatchObject({ tone: 'warning', title: t(key) });
    const kept = await Promise.all((await drafts.store!.keys()).map((k) => drafts.store!.get(k)));
    expect(kept).toContainEqual(expect.objectContaining({ body: expect.objectContaining({ name: 'Kost II' }) }));
  });

  it('saved: said with the name of the chapter', async () => {
    const s = save();
    const { answer, release } = gated(saved);
    answers['PUT /api/chapters/c1'] = answer;
    s.rename('Kost II');
    const running = await s.start(() => s.hook().requestSave('draft'));
    await waitFor(() => expect(lines()).toHaveLength(1));
    s.view.unmount();
    release();
    await running.end();
    expect(vi.mocked(showToast).mock.calls).toEqual([
      [{ tone: 'success', title: t('editor.toast.saved'), description: 'Kost II' }],
    ]);
  });
});

describe('useChapterSave: a create without an answer, repeated', () => {
  /** "Femur" is sent and not answered; the repeat then answers with the chapter it made. */
  async function openCreate() {
    const s = save({ isNew: true });
    answers['POST /api/chapters'] = lost;
    await s.run(() => s.hook().requestSave('draft'));
    const made = { ...requests.at(-1)!.body, id: 'c1', version: 1, state: 'draft' };
    answers['POST /api/chapters'] = () => json(made, 201);
    server = made as unknown as Chapter;
    requests = [];
    vi.mocked(showToast).mockClear();
    return s;
  }

  it('unchanged: the answer of the create is the saved chapter, whatever was read after it', async () => {
    const s = await openCreate();
    server = { ...server, name: 'Cizí', version: 2 };
    await s.run(() => s.hook().requestSave('draft'));
    expect(lines()).toEqual(['POST /api/chapters', 'GET /api/chapters/c1']);
    expect(titles()).toEqual([t('editor.toast.created')]);
  });

  it('with newer text: written over what was read, at the version the create made', async () => {
    const s = await openCreate();
    server = { ...server, state: 'published' };
    // The answer of the edit is lost: stored in the state the chapter was read in, it is recognised.
    answers['PUT /api/chapters/c1'] = () => {
      server = { ...server, ...requests.at(-1)!.body, version: 2 } as Chapter;
      return lost();
    };
    s.rename('Femur 2');
    await s.run(() => s.hook().requestSave('draft'));
    expect(requests.find((r) => r.line === 'PUT /api/chapters/c1')!.body['version']).toBe(1);
    expect(s.hook().failure).toBeNull();
    expect(titles()).toEqual([t('editor.toast.created')]);
  });

  it('with newer text over someone else’s change: a conflict, the text kept over the create’s version', async () => {
    const s = await openCreate();
    server = { ...server, version: 2 };
    answers['PUT /api/chapters/c1'] = () => problem(409, 'VERSION_CONFLICT');
    await looked();
    s.rename('Femur 2');
    await s.run(() => s.hook().requestSave('draft'));
    expect(s.hook().state.conflict).toEqual({ about: 'write', moved: false, kept: true });
    const copy = written(draftKey('alice-sub', 'chapter', 'c1'));
    expect(copy).toMatchObject({ baseVersion: 1, body: { name: 'Femur 2' } });
  });

  it('the editor left meanwhile: the text is still stored, and nobody is moved', async () => {
    const s = await openCreate();
    const { answer, release } = gated(answers['POST /api/chapters']!);
    answers['POST /api/chapters'] = answer;
    s.rename('Femur 2');
    onCreated.mockClear();
    const running = await s.start(() => s.hook().requestSave('draft'));
    await waitFor(() => expect(lines()).toHaveLength(1));
    s.view.unmount();
    release();
    await running.end();
    expect(lines()).toContain('PUT /api/chapters/c1');
    expect(onCreated).not.toHaveBeenCalled();
    expect(titles()).toEqual([t('editor.toast.created')]);
  });
});

describe('useChapterSave: left while only the read before the write runs', () => {
  it('a read that fails: not saved, as nothing was sent', async () => {
    const s = save();
    answers['POST /api/chapters/c1/publish'] = lost;
    answers['GET /api/chapters/c1'] = lost;
    await s.run(() => s.hook().publish(content));
    const { answer, release } = gated(lost);
    answers['GET /api/chapters/c1'] = answer;
    requests = [];
    vi.mocked(showToast).mockClear();
    const running = await s.start(() => s.hook().requestSave('draft'));
    await waitFor(() => expect(lines()).toEqual(['GET /api/chapters/c1']));
    s.view.unmount();
    release();
    await running.end();
    expect(lines()).toEqual(['GET /api/chapters/c1']);
    expect(titles()).toEqual([t('editor.left.notSaved')]);
  });
});
