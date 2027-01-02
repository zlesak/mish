// @vitest-environment jsdom
// The editor's save on its own (#553): what is sent and in which order, what becomes of edits made meanwhile, which
// states of the save stay side by side, and where the keyboard goes. Over the real draft and check, without the editor.
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { useLayoutEffect } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LostSave, OpenCreate } from '@mish/api-client';
import type { QuizInput, QuizWithAnswers } from '@mish/api-client/quizzes';
import { SessionUserChangedError } from '@mish/auth';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { draftKey, type DraftRecord, type DraftStore } from '@mish/ui/local-draft';
import { showToast } from '@mish/ui/toast';
import { fromQuiz } from '../../src/editor/draft';
import type { ReloadResult } from '../../src/editor/saveState';
import { useEditorFocus } from '../../src/editor/useEditorFocus';
import { useQuizCheck } from '../../src/editor/useQuizCheck';
import { useQuizDraft } from '../../src/editor/useQuizDraft';
import { useQuizSave } from '../../src/editor/useQuizSave';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, testQueryClient } from '../render';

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

const question = (questionId: string) => ({
  questionId,
  type: 'SINGLE_CHOICE' as const,
  questionText: 'Která?',
  points: 1,
  options: [
    { itemId: `${questionId}-a`, text: 'A' },
    { itemId: `${questionId}-b`, text: 'B' },
  ],
  key: { type: 'SINGLE_CHOICE' as const, correctItemId: `${questionId}-a` },
});
const stored: QuizWithAnswers = {
  id: 'q1',
  name: 'Kosti',
  description: 'Popis',
  chapterId: null,
  timeLimit: 0,
  maxAttempts: null,
  showCorrectAnswers: false,
  state: 'draft',
  version: 3,
  questionCount: 2,
  maxScore: 2,
  hasTextureQuestion: false,
  issues: [],
  questions: [question('k1'), question('k2')],
};
const texture: QuizWithAnswers = {
  ...stored,
  questions: [
    {
      questionId: 't1',
      type: 'TEXTURE_CLICK',
      questionText: 'Kde?',
      points: 1,
      modelId: 'm1',
      textureId: 't',
      key: { type: 'TEXTURE_CLICK', areaId: 'a' },
    },
  ],
};
const model = (state: string) => ({
  id: 'm1',
  name: 'Koule',
  state,
  version: 1,
  otherTextures: [{ id: 't', name: 'T', areas: [{ areaId: 'a', color: '#ff0000', name: 'Pól' }] }],
});

/** What the server answers a request with, by "METHOD path"; anything else succeeds. */
let answers: Record<string, () => Response | Promise<Response>>;
let requests: { line: string; key: string | null; body: Record<string, unknown> }[];
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = (status: number, code: string, errors?: unknown[]) =>
  json({ status, code, title: code, errors }, status);
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const line = `${init?.method ?? 'GET'} ${url.pathname}`;
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
  requests.push({ line, key: new Headers(init?.headers).get('Idempotency-Key'), body });
  const answer = answers[line];
  if (answer) return answer();
  if (line === 'GET /api/chapters') return json({ elements: [], page: 0, size: 100, total: 0 });
  if (line === 'GET /api/models/m1') return json(model('draft'));
  if (line === 'POST /api/quizzes') return json({ ...body, id: 'new1', version: 1, state: 'draft' }, 201);
  if (line === 'PUT /api/quizzes/q1') return json({ ...stored, ...body, version: 4 });
  if (line.endsWith('/publish')) return json({ state: 'published' });
  return json(stored);
});
const writes = () => requests.filter((r) => !r.line.startsWith('GET'));
const gated = (answer: () => Response) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  return { answer: () => gate.then(answer), release: () => release() };
};

let i18n: I18n;
const t = (key: string, options?: Record<string, unknown>) => i18n.t(`quiz-editor:${key}`, options ?? {});
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'Alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
});
beforeEach(() => {
  answers = {};
  requests = [];
  drafts.renew();
  vi.mocked(showToast).mockClear();
});
afterEach(() => cleanup());

const onStay = vi.fn();
const onCreated = vi.fn();
const reload = vi.fn<() => Promise<ReloadResult>>();

/** The hooks of the editor over a page that has only what the keyboard is sent to. */
function editor(quiz?: QuizWithAnswers) {
  onStay.mockClear();
  onCreated.mockClear();
  const unknownRef = { current: undefined as number | undefined };
  const lostRef = { current: undefined as LostSave<QuizWithAnswers> | undefined };
  const createRef = { current: undefined as OpenCreate<QuizInput> | undefined };
  const current = {} as {
    form: ReturnType<typeof useQuizDraft>;
    save: ReturnType<typeof useQuizSave>;
    focus: ReturnType<typeof useEditorFocus>;
  };
  function Harness() {
    const form = useQuizDraft({ quiz, restored: undefined });
    const data = useQuizCheck(quiz, form.draft);
    const props = {
      ...(quiz ? { quiz } : null),
      basePath: '/quizzes',
      reload,
      restored: undefined,
      stayed: false,
      onRestore: () => {},
      onStay,
      onCreated,
      unknownRef,
      lostRef,
      createRef,
    };
    const save = useQuizSave(props, form, data);
    const { rootRef, blockedRef, publishFailedRef, reloadFailedRef, ...focus } = useEditorFocus({
      form,
      save,
      reloaded: false,
      restored: false,
      whole: true,
      narrow: false,
    });
    useLayoutEffect(() => void Object.assign(current, { form, save, focus }));
    return (
      <div ref={rootRef}>
        <div data-field="/name">
          <input data-testid="name" />
        </div>
        {form.draft.questions.map((q, index) => (
          <section key={q.uid} data-question={q.uid}>
            <h3 tabIndex={-1} data-field={`/questions/${index}`} />
            <span data-control="menu">
              <button data-testid={`menu-${index}`} />
            </span>
          </section>
        ))}
        <div tabIndex={-1} data-field="add-question" />
        <button data-save-button="draft" />
        <button data-save-button="main" />
        <div ref={blockedRef} tabIndex={-1} data-testid="blocked" />
        <div ref={publishFailedRef} tabIndex={-1} data-testid="publishFailed" />
        <div ref={reloadFailedRef} tabIndex={-1} data-testid="reloadFailed" />
      </div>
    );
  }
  const client = testQueryClient();
  const view = render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Harness />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return { current, view, unknownRef };
}

const rename = (current: ReturnType<typeof editor>['current'], name: string) =>
  act(() => current.form.changeBasics({ name }));
const press = (current: ReturnType<typeof editor>['current'], intent: 'save' | 'publish') => {
  let done!: Promise<void>;
  act(() => void (done = current.save.requestSave(intent)));
  return () => act(() => done);
};
const run = (current: ReturnType<typeof editor>['current'], intent: 'save' | 'publish') => press(current, intent)();
const focused = () => document.activeElement as HTMLElement;

describe('the check before a save', () => {
  it('sends nothing over a form with errors, leaves the chosen question and takes the keyboard to the notice', async () => {
    const { current, view } = editor(stored);
    await rename(current, '');
    await act(() => current.form.changeQuestion('k2', { ...current.form.draft.questions[1]!, text: '' }));
    await run(current, 'save');
    expect(writes()).toEqual([]);
    expect(current.save.state).toMatchObject({ blocked: 'save', refusals: 1 });
    expect(current.form.current).toBeNull();
    expect(focused()).toBe(view.getByTestId('blocked'));
  });

  it('reads a draft model again before publishing, and sends what was typed during the read', async () => {
    const { current } = editor(texture);
    await waitFor(() => expect(requests.map((r) => r.line)).toContain('GET /api/models/m1'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    const read = gated(() => json(model('published')));
    answers['GET /api/models/m1'] = read.answer;
    const done = press(current, 'publish');
    expect([current.save.busy, current.save.saving]).toEqual(['publish', null]);
    await rename(current, 'Během čtení');
    read.release();
    await done();
    expect(writes().map((r) => r.line)).toEqual(['PUT /api/quizzes/q1', 'POST /api/quizzes/q1/publish']);
    expect(writes()[0]!.body).toMatchObject({ name: 'Během čtení', version: 3 });
  });

  it('drops an earlier press that still reads the models', async () => {
    const { current } = editor(texture);
    await waitFor(() => expect(requests.map((r) => r.line)).toContain('GET /api/models/m1'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    const read = gated(() => json(model('published')));
    answers['GET /api/models/m1'] = read.answer;
    const first = press(current, 'publish');
    await run(current, 'save');
    expect(current.save.state.reading).toBe('publish');
    read.release();
    await first();
    expect(writes().map((r) => r.line)).toEqual(['PUT /api/quizzes/q1']);
    expect(current.save.state.reading).toBeNull();
  });
});

describe('saving', () => {
  it('a new quiz is created with a key and then published', async () => {
    const { current } = editor();
    await act(() => {
      current.form.changeBasics({ name: 'Nový', description: 'Popis' });
      const q = current.form.draft.questions[0]!;
      if (q.type !== 'SINGLE_CHOICE') throw new Error('not single choice');
      const options = q.options.map((o, i) => ({ ...o, text: String(i) }));
      current.form.changeQuestion(q.uid, { ...q, text: 'Co?', options, correct: options[0]!.id });
    });
    await run(current, 'publish');
    expect(writes().map((r) => r.line)).toEqual(['POST /api/quizzes', 'POST /api/quizzes/new1/publish']);
    expect(writes()[0]!.key).toBeTruthy();
    expect(writes()[1]!.body).toEqual({ version: 1 });
    expect(vi.mocked(showToast)).toHaveBeenLastCalledWith({
      tone: 'success',
      title: t('toast.published'),
      description: t('toast.seenBy.everybody'),
    });
  });

  it('text typed while it runs stays unsaved, over the stored version, and the author is told', async () => {
    const answer = gated(() => json({ ...stored, name: 'Poslaný', version: 4 }));
    answers['PUT /api/quizzes/q1'] = answer.answer;
    const { current } = editor(stored);
    await rename(current, 'Poslaný');
    const done = press(current, 'save');
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect([current.save.saving, current.save.sending, current.save.dirty]).toEqual(['save', true, false]);
    await rename(current, 'Psáno dál');
    answer.release();
    await done();
    expect([current.save.saving, current.save.dirty]).toEqual([null, true]);
    expect(current.form.initial.name).toBe('Poslaný');
    expect(current.form.draft.name).toBe('Psáno dál');
    expect(onStay).toHaveBeenCalledWith(expect.objectContaining({ version: 4 }));
    expect(onCreated).not.toHaveBeenCalled();
    expect(vi.mocked(showToast)).toHaveBeenLastCalledWith({
      id: 'quiz-saved-earlier',
      tone: 'warning',
      title: t('toast.savedEarlier'),
    });
  });

  it('a failure is said until the next press, and the keyboard returns to the pressed button', async () => {
    answers['PUT /api/quizzes/q1'] = () => problem(403, 'NOT_PERMITTED');
    const { current } = editor(stored);
    await rename(current, 'Jinak');
    await run(current, 'save');
    expect(current.save.error).toMatchObject({ code: 'NOT_PERMITTED' });
    await waitFor(() => expect(focused().getAttribute('data-save-button')).toBe('draft'));
    await rename(current, '');
    await run(current, 'save');
    expect(current.save.error).toBeNull();
  });

  it('a version conflict: what the dialog says, and the button its closing returns to', async () => {
    answers['PUT /api/quizzes/q1'] = () => problem(409, 'VERSION_CONFLICT');
    const { current } = editor(stored);
    await rename(current, 'Moje');
    await run(current, 'save');
    expect(current.save.state.conflict).toEqual({ about: 'write', from: 'draft', moved: false, kept: true });
    expect(current.save.error).toBeNull();
    await act(() => current.save.closeConflict());
    expect(current.save.state.conflict).toBeNull();
    expect(focused().getAttribute('data-save-button')).toBe('draft');
  });

  it('a refused publish: the editor goes on over the saved draft and shows what the server named', async () => {
    const errors = [{ pointer: '/questions/1/questionText', code: 'QUESTION_TEXT_EMPTY' }];
    answers['POST /api/quizzes/q1/publish'] = () => problem(422, 'VALIDATION_FAILED', errors);
    const { current, view } = editor(stored);
    await rename(current, 'Moje');
    await run(current, 'publish');
    expect(current.save.state).toMatchObject({ status: { is: 'publishFailed' }, blocked: 'publish', refusals: 0 });
    expect(current.form.refused).toMatchObject([{ pointer: '/questions/1/questionText', server: true }]);
    expect(onStay).toHaveBeenCalledWith(expect.objectContaining({ version: 4 }));
    expect(current.save.dirty).toBe(false);
    expect(focused()).toBe(view.getByTestId('publishFailed'));
    // The next press takes the server's findings back, with nothing changed in the form.
    await run(current, 'save');
    expect(current.form.refused).toEqual([]);
  });

  it('a publish that met someone else’s change: the new quiz is at its edit address and the dialog says it', async () => {
    answers['POST /api/quizzes/new1/publish'] = () => problem(409, 'VERSION_CONFLICT');
    answers['GET /api/quizzes/new1/with-answers'] = () => json({ ...stored, id: 'new1', version: 5 });
    const { current } = editor();
    await act(() => {
      current.form.changeBasics({ name: 'Nový', description: 'Popis' });
      const q = current.form.draft.questions[0]!;
      if (q.type !== 'SINGLE_CHOICE') throw new Error('not single choice');
      const options = q.options.map((o, i) => ({ ...o, text: String(i) }));
      current.form.changeQuestion(q.uid, { ...q, text: 'Co?', options, correct: options[0]!.id });
    });
    await run(current, 'publish');
    expect(onCreated).toHaveBeenCalledWith('new1');
    expect(current.save.state.conflict).toEqual({ about: 'publish', unknown: false });
    expect(current.save.saving).toBeNull();
  });
});

describe('the copy kept in the browser', () => {
  const key = draftKey('alice-sub', 'quiz', 'q1');

  it('a publish that met a conflict keeps the text past the version it was typed over', async () => {
    answers['POST /api/quizzes/q1/publish'] = () => problem(409, 'VERSION_CONFLICT');
    const { current } = editor(stored);
    await rename(current, 'Moje');
    await run(current, 'publish');
    expect(current.save.state.conflict).toMatchObject({ about: 'publish' });
    expect(written(key)).toMatchObject({ kept: true, body: { name: 'Moje' } });
  });

  it('a quiz deleted before its publish takes the offered text with it', async () => {
    await drafts.store!.put(key, {
      baseVersion: 3,
      savedAt: Date.now() - 1000,
      body: { ...fromQuiz(stored), name: 'Starší' },
    });
    answers['POST /api/quizzes/q1/publish'] = () => problem(404, 'NOT_FOUND');
    const { current } = editor(stored);
    await waitFor(async () => expect(await drafts.store!.keys()).toEqual([expect.stringContaining(`${key}~`)]));
    await rename(current, 'Moje');
    await run(current, 'publish');
    await waitFor(async () => expect(await drafts.store!.keys()).toEqual([]));
  });
});

describe('after a save', () => {
  it('a publish without an answer is forgotten: the next save writes without reading the quiz', async () => {
    const answer = gated(() => json({ ...stored, name: 'Poslaný', version: 4 }));
    answers['PUT /api/quizzes/q1'] = answer.answer;
    const { current, unknownRef } = editor(stored);
    unknownRef.current = 3;
    await rename(current, 'Poslaný');
    const done = press(current, 'save');
    await waitFor(() => expect(writes()).toHaveLength(1));
    // Typed meanwhile, so the editor stays.
    await rename(current, 'Psáno dál');
    answer.release();
    await done();
    delete answers['PUT /api/quizzes/q1'];
    requests = [];
    await run(current, 'save');
    expect(requests.map((r) => r.line)).toEqual(['PUT /api/quizzes/q1']);
  });

  it('a create found to have made older text is what the form is compared with from then on (#646)', async () => {
    let first: Record<string, unknown> | undefined;
    answers['POST /api/quizzes'] = () => {
      if (!first) {
        first = requests.at(-1)!.body;
        throw new TypeError('Failed to fetch');
      }
      return json({ ...first, id: 'new1', version: 1, state: 'draft' }, 201);
    };
    answers['GET /api/quizzes/new1/with-answers'] = () => json({ ...stored, ...first, id: 'new1', version: 1 });
    answers['PUT /api/quizzes/new1'] = () => problem(403, 'NOT_PERMITTED');
    const { current } = editor();
    await act(() => {
      current.form.changeBasics({ name: 'Nový', description: 'Popis' });
      const q = current.form.draft.questions[0]!;
      if (q.type !== 'SINGLE_CHOICE') throw new Error('not single choice');
      const options = q.options.map((o, i) => ({ ...o, text: String(i) }));
      current.form.changeQuestion(q.uid, { ...q, text: 'Co?', options, correct: options[0]!.id });
    });
    await run(current, 'save');
    await rename(current, 'Nový II');
    await run(current, 'save');
    expect(writes().map((r) => r.line)).toEqual(['POST /api/quizzes', 'POST /api/quizzes', 'PUT /api/quizzes/new1']);
    expect(current.form.initial.name).toBe('Nový');
    expect(current.form.draft.name).toBe('Nový II');
  });
});

describe('reading the current version', () => {
  it('a failed read is said, each time anew, with the keyboard on it', async () => {
    reload.mockResolvedValue({ loaded: false, error: new TypeError('Failed to fetch') });
    const { current, view } = editor(stored);
    await act(() => current.save.loadCurrent());
    const first = current.save.state.reload.failure;
    expect(first).toEqual({ reason: 'other' });
    expect(focused()).toBe(view.getByTestId('reloadFailed'));
    await act(() => current.save.loadCurrent());
    expect(current.save.state.reload.failure).not.toBe(first);
    reload.mockResolvedValue({ loaded: true });
    await act(() => current.save.loadCurrent());
    expect(current.save.state.reload).toEqual({ pending: false, failure: null });
  });
});

describe('the keyboard after a change of the questions', () => {
  it('goes to the added question, to the neighbour of a removed one, and stays with the question that moved', async () => {
    const { current, view } = editor(stored);
    const heading = (n: number) => view.container.querySelector(`[data-field="/questions/${n}"]`);
    await act(() => current.focus.addQuestion('ORDERING'));
    expect(focused()).toBe(heading(2));
    expect(current.focus.announcement).toBe(t('announce.added', { n: 3 }));
    await act(() => current.focus.duplicateQuestion(0));
    expect(focused()).toBe(heading(1));
    await act(() => current.focus.moveQuestion(1, 2, 'card', 'menu'));
    expect(focused()).toBe(view.getByTestId('menu-2'));
    await act(() => current.focus.moveQuestion(2, 3, 'card', 'title'));
    expect(focused()).toBe(heading(3));
    await act(() => current.focus.removeQuestion(3, 'card'));
    expect(focused()).toBe(heading(2));
    for (let i = 2; i >= 0; i--) await act(() => current.focus.removeQuestion(i, 'card'));
    expect(focused().getAttribute('data-field')).toBe('add-question');
  });

  it('goes to the field of a finding, its question chosen, and to the name after the offer is gone', async () => {
    const { current, view } = editor(stored);
    await act(() => current.focus.showFinding('/questions/1/key'));
    expect(current.form.current).toBe('k2');
    expect(focused()).toBe(view.container.querySelector('[data-field="/questions/1"]'));
    await act(() => current.focus.toName());
    expect(focused()).toBe(view.getByTestId('name'));
  });
});

describe('one save at a time', () => {
  it('a second press while the save runs sends nothing', async () => {
    const answer = gated(() => json({ ...stored, name: 'Poslaný', version: 4 }));
    answers['PUT /api/quizzes/q1'] = answer.answer;
    const { current } = editor(stored);
    await rename(current, 'Poslaný');
    const done = press(current, 'save');
    await waitFor(() => expect(writes()).toHaveLength(1));
    const again = press(current, 'save');
    answer.release();
    await done();
    await again();
    expect(writes()).toHaveLength(1);
  });

  it('the next press after a failed save sends again', async () => {
    answers['PUT /api/quizzes/q1'] = () => problem(403, 'NOT_PERMITTED');
    const { current } = editor(stored);
    await rename(current, 'Jinak');
    await run(current, 'save');
    await run(current, 'save');
    expect(writes()).toHaveLength(2);
  });
});

describe('the answer comes after the editor was left', () => {
  const lost = (): never => {
    throw new TypeError('Failed to fetch');
  };
  const another = (): never => {
    throw new SessionUserChangedError();
  };
  const leave = async (outcome: () => Response) => {
    const answer = gated(outcome);
    answers['PUT /api/quizzes/q1'] = answer.answer;
    answers['GET /api/quizzes/q1/with-answers'] = lost;
    const { current, view } = editor(stored);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await rename(current, 'Poslaný');
    const done = press(current, 'save');
    await waitFor(() => expect(writes()).toHaveLength(1));
    view.unmount();
    answer.release();
    await done();
    return vi.mocked(showToast).mock.calls;
  };

  it.each([
    ['no answer', lost, 'left.saveUnknown'],
    ['a refusal', () => problem(403, 'NOT_PERMITTED'), 'left.notSaved'],
    ['a version conflict', () => problem(409, 'VERSION_CONFLICT'), 'left.saveConflict'],
    ['another person signed in', another, 'left.saveUnknown'],
  ])('%s: said, and the text is kept', async (_, outcome, key) => {
    const calls = await leave(outcome);
    expect(calls.at(-1)![0]).toMatchObject({ tone: 'warning', title: t(key) });
    const kept = await Promise.all((await drafts.store!.keys()).map((k) => drafts.store!.get(k)));
    expect(kept).toContainEqual(expect.objectContaining({ body: expect.objectContaining({ name: 'Poslaný' }) }));
  });

  it('a failure while an unsettled publish is said gets out, and no second message follows', async () => {
    answers['POST /api/quizzes/q1/publish'] = () => problem(409, 'VERSION_CONFLICT');
    const answer = gated(() => json({ ...stored, name: 'Poslaný', version: 4 }));
    answers['PUT /api/quizzes/q1'] = answer.answer;
    const { current, view } = editor(stored);
    await rename(current, 'Poslaný');
    const done = current.save.requestSave('publish');
    await waitFor(() => expect(writes()).toHaveLength(1));
    view.unmount();
    vi.mocked(showToast).mockImplementationOnce(() => {
      throw new Error('toast failed');
    });
    answer.release();
    await expect(done).rejects.toThrow('toast failed');
    expect(vi.mocked(showToast)).toHaveBeenCalledTimes(1);
  });

  it('saved: said with the name of the quiz', async () => {
    const calls = await leave(() => json({ ...stored, name: 'Poslaný', version: 4 }));
    expect(calls).toEqual([[{ tone: 'success', title: t('toast.saved'), description: 'Poslaný' }]]);
  });
});
