// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { showToast } from '@mish/ui/toast';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, currentState, goTo, loadI18n, remote, testQueryClient } from '../render';
import { heldWrites } from '../heldWrites';

vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));

let i18n: I18n;
let quiz: Record<string, unknown>;
const base = {
  id: 'q1',
  name: 'Kosti stehna',
  state: 'draft',
  ownerId: 'alice-sub',
  creatorName: 'alice',
  timeLimit: 0,
  questionCount: 2,
  maxScore: 4,
  showCorrectAnswers: false,
  hasTextureQuestion: true,
  version: 4,
  questions: [],
  issues: [],
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let reply: (key: string) => Response | undefined;
let attempts: unknown = { quizId: 'q1', attemptsUsed: 0, running: null };
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const { pathname, search } = new URL(String(input), 'https://app');
  const key = `${init?.method ?? 'GET'} ${pathname}${search}`;
  const custom = reply(key);
  if (custom) return custom;
  if (key === 'GET /api/quizzes/q1') return json(quiz);
  if (key === 'GET /api/attempts?quizId=q1') return json(attempts);
  return json({ type: 'about:blank', title: 'x', status: 404, code: 'NOT_FOUND' }, 404);
});
const writes = () =>
  fetchSpy.mock.calls
    .filter(([, init]) => init?.method && init.method !== 'GET')
    .map(([u, init]) => `${init!.method} ${u} ${String(init!.body ?? '')}`);

beforeAll(async () => {
  i18n = await loadI18n();
  await Promise.all([import('../../src/detail/QuizDetail'), import('@mish/ui/dialog')]);
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  vi.mocked(showToast).mockClear();
  fetchSpy.mockClear();
  attempts = { quizId: 'q1', attemptsUsed: 0, running: null };
});
const attemptReads = () =>
  fetchSpy.mock.calls.filter(([u]) => new URL(String(u), 'https://app').pathname === '/api/attempts');
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quizzes:${key}`, options);

describe('quiz detail for the owner teacher', () => {
  it('a draft: state, Upravit, Publikovat; no start button; reads the quiz with findings (getQuiz)', async () => {
    quiz = { ...base };
    reply = () => undefined;
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Kosti stehna' })).toBeTruthy();
    expect(screen.getByText(t('detail.teacher.state.draft'))).toBeTruthy();
    expect(screen.getByRole('link', { name: t('detail.teacher.edit') }).getAttribute('href')).toBe('/quizzes/q1/edit');
    expect(screen.getByRole('link', { name: t('detail.teacher.results') }).getAttribute('href')).toBe(
      '/quizzes/q1/results',
    );
    expect(screen.getByRole('button', { name: t('detail.teacher.publish') })).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('detail.start.button') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('detail.owner.button') })).toBeNull();
    // A draft cannot be taken by anyone (quiz.take): no attempt state is asked for either.
    expect(attemptReads()).toEqual([]);
    // Nor a start block waiting for a state that is never asked for.
    expect(screen.queryByText(t('common.loading'))).toBeNull();
  });

  it.each([
    ['draft', ['detail.teacher.publish', 'detail.teacher.results', 'detail.teacher.edit', 'detail.teacher.delete']],
    [
      'published',
      ['detail.teacher.results', 'detail.teacher.edit', 'detail.teacher.unpublish', 'detail.teacher.delete'],
    ],
  ])('NAV-028: the actions of a %s quiz end with deleting', async (state, order) => {
    quiz = { ...base, state };
    reply = () => undefined;
    render(remote(i18n, '/quizzes/q1'));
    const remove = await screen.findByRole('button', { name: t('detail.teacher.delete') });
    const words = order.map((key) => t(key));
    const named = [...remove.parentElement!.querySelectorAll(':scope > a, :scope > button')].map(
      (el) => el.textContent ?? '',
    );
    expect(named.filter((name) => words.includes(name))).toEqual(words);
    expect(named.at(-1)).toBe(words.at(-1));
  });

  it('Publikovat sends the version seen and reloads', async () => {
    quiz = { ...base };
    reply = (key) => {
      if (key === 'POST /api/quizzes/q1/publish') {
        quiz = { ...base, state: 'published', version: 5 };
        return json(quiz);
      }
      return undefined;
    };
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1'));
    await user.click(await screen.findByRole('button', { name: t('detail.teacher.publish') }));
    expect(await screen.findByRole('button', { name: t('detail.teacher.unpublish') })).toBeTruthy();
    expect(writes()).toEqual(['POST /api/quizzes/q1/publish {"version":4}']);
  });

  it('#559: after "Publikovat" the page shows the new state while it reads the quiz again', async () => {
    quiz = { ...base };
    let published = false;
    reply = (key) => {
      if (key === 'GET /api/quizzes/q1' && published) return new Promise<Response>(() => undefined) as never;
      if (key !== 'POST /api/quizzes/q1/publish') return undefined;
      published = true;
      return json({ id: 'q1', name: base.name, state: 'published', version: 5 });
    };
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1'));
    await user.click(await screen.findByRole('button', { name: t('detail.teacher.publish') }));
    expect(await screen.findByRole('button', { name: t('detail.teacher.unpublish') })).toBeTruthy();
  });

  it('#670: publishing takes nothing away: the parameters stay, the start loads, the focus stays', async () => {
    quiz = { ...base };
    let answer!: (r: Response) => void;
    reply = (key) => {
      if (key === 'GET /api/attempts?quizId=q1') return new Promise<Response>((resolve) => (answer = resolve)) as never;
      if (key !== 'POST /api/quizzes/q1/publish') return undefined;
      quiz = { ...base, state: 'published', version: 5 };
      return json(quiz);
    };
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1'));
    const publish = await screen.findByRole('button', { name: t('detail.teacher.publish') });
    const dt = screen.getByText(t('detail.params.showCorrect'));
    await user.click(publish);
    const unpublish = await screen.findByRole('button', { name: t('detail.teacher.unpublish') });
    expect(screen.getByText(t('detail.params.showCorrect'))).toBe(dt);
    expect(screen.getByText(t('detail.teacher.state.published'))).toBeTruthy();
    // The state of the attempts is being read: loading, not a failure.
    expect(screen.queryByText(t('detail.attemptsState.error'))).toBeNull();
    expect(screen.getByText(t('common.loading'))).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(unpublish));
    await act(async () => answer(json(attempts)));
    expect(await screen.findByRole('link', { name: t('detail.start.button') })).toBeTruthy();
    expect(screen.getByText(t('detail.params.showCorrect'))).toBe(dt);
  });

  it('unpublished models block publishing: their names are listed', async () => {
    quiz = { ...base };
    reply = (key) =>
      key === 'POST /api/quizzes/q1/publish'
        ? json(
            {
              type: 'x',
              title: 'x',
              status: 422,
              code: 'MODEL_NOT_PUBLISHED',
              params: { models: [{ id: 'm1', name: 'Femur' }] },
            },
            422,
          )
        : undefined;
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1'));
    await user.click(await screen.findByRole('button', { name: t('detail.teacher.publish') }));
    expect(await screen.findByText(t('detail.teacher.modelNotPublished.title'))).toBeTruthy();
    expect(screen.getByText(t('detail.teacher.modelNotPublished.models', { names: 'Femur' }))).toBeTruthy();
  });

  it('a version conflict on publish shows the problem and reloads the quiz', async () => {
    quiz = { ...base };
    reply = (key) => {
      if (key !== 'POST /api/quizzes/q1/publish') return undefined;
      quiz = { ...base, name: 'Přejmenovaný', version: 7 };
      return json({ type: 'x', title: 'x', status: 409, code: 'VERSION_CONFLICT', params: { currentVersion: 7 } }, 409);
    };
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1'));
    await user.click(await screen.findByRole('button', { name: t('detail.teacher.publish') }));
    expect(await screen.findByText(t('detail.teacher.reloaded'))).toBeTruthy();
    // #616: the page is open and shows the failure itself.
    expect(showToast).not.toHaveBeenCalled();
    expect(await screen.findByRole('heading', { level: 1, name: 'Přejmenovaný' })).toBeTruthy();
  });

  it('a draft without a chapter says that everybody signed in will see it, and offers the join', async () => {
    quiz = { ...base };
    reply = () => undefined;
    render(remote(i18n, '/quizzes/q1'));
    const button = await screen.findByRole('button', { name: t('detail.teacher.publish') });
    const said = document.getElementById(button.getAttribute('aria-describedby')!)!;
    expect(said.textContent).toContain(t('detail.teacher.whoSees.everybody'));
    const join = screen.getByRole('link', { name: t('detail.teacher.whoSees.join') });
    expect(join.getAttribute('href')).toBe('/quizzes/q1/edit');
    await userEvent.click(join);
    // The editor is a lazy page and the router navigates in a transition: the step commits once the chunk resolves,
    // which on a busy runner is after the click returns.
    await waitFor(() => expect(currentState()).toEqual({ field: '/chapterId' }));
    expect(currentLocation()).toBe('/quizzes/q1/edit');
  });

  it('a draft of a chapter says that the readers of the chapter will see it', async () => {
    quiz = { ...base, chapterId: 'c1', chapterName: 'Kosti' };
    reply = () => undefined;
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByText(t('detail.teacher.whoSees.chapter'))).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('detail.teacher.whoSees.join') })).toBeNull();
  });

  it.each([
    { chapterId: undefined, who: 'everybody' },
    { chapterId: 'c1', who: 'chapter' },
  ])('the message after publishing names who sees the quiz ($who)', async ({ chapterId, who }) => {
    quiz = { ...base, ...(chapterId ? { chapterId, chapterName: 'Kosti' } : {}) };
    reply = (key) => (key === 'POST /api/quizzes/q1/publish' ? json({ ...quiz, state: 'published' }) : undefined);
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1'));
    await user.click(await screen.findByRole('button', { name: t('detail.teacher.publish') }));
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith({
        tone: 'success',
        title: t('detail.teacher.published', { name: 'Kosti stehna' }),
        description: t(`detail.teacher.seenBy.${who}`),
      }),
    );
  });

  it('Zrušit publikování asks first (writers finish), then sends the version', async () => {
    quiz = { ...base, state: 'published' };
    reply = (key) => {
      if (key === 'POST /api/quizzes/q1/unpublish') {
        quiz = { ...base, version: 5 };
        return json(quiz);
      }
      return undefined;
    };
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1'));
    await user.click(await screen.findByRole('button', { name: t('detail.teacher.unpublish') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('detail.teacher.unpublishDialog.title') });
    expect(within(dialog).getByText(t('detail.teacher.unpublishDialog.text', { name: 'Kosti stehna' }))).toBeTruthy();
    expect(writes()).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: t('detail.teacher.unpublish') }));
    expect(await screen.findByRole('button', { name: t('detail.teacher.publish') })).toBeTruthy();
    expect(writes()).toEqual(['POST /api/quizzes/q1/unpublish {"version":4}']);
  });

  it('Smazat confirms, deletes with ?version and goes to the listing', async () => {
    quiz = { ...base };
    reply = (key) => (key === 'DELETE /api/quizzes/q1?version=4' ? new Response(null, { status: 204 }) : undefined);
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1'));
    await user.click(await screen.findByRole('button', { name: t('detail.teacher.delete') }));
    const dialog = await screen.findByRole('alertdialog', { name: /^Smazat kvíz „.+“\?$/ });
    await user.click(within(dialog).getByRole('button', { name: t('detail.teacher.delete') }));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes'));
    expect(writes()).toEqual(['DELETE /api/quizzes/q1?version=4 ']);
  });

  it('#584: a delete that ends after the teacher left moves nobody', async () => {
    quiz = { ...base };
    let release!: (response: Response) => void;
    reply = (key) => {
      if (key === 'GET /api/quizzes/q2') return json({ ...base, id: 'q2', name: 'Lebka' });
      return key === 'DELETE /api/quizzes/q1?version=4'
        ? (new Promise<Response>((resolve) => (release = resolve)) as unknown as Response)
        : undefined;
    };
    const user = userEvent.setup();
    // Both details were read before: going to the other one shows it at once, on the same page component.
    render(remote(i18n, '/quizzes/q2'));
    await screen.findByRole('heading', { level: 1, name: 'Lebka' });
    await act(async () => void (await goTo('/quizzes/q1')));
    await screen.findByRole('heading', { level: 1, name: 'Kosti stehna' });
    await user.click(await screen.findByRole('button', { name: t('detail.teacher.delete') }));
    const dialog = await screen.findByRole('alertdialog', { name: /^Smazat kvíz „.+“\?$/ });
    await user.click(within(dialog).getByRole('button', { name: t('detail.teacher.delete') }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    await act(async () => void (await goTo('/quizzes/q2')));
    await act(async () => {
      release(new Response(null, { status: 204 }));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(currentLocation()).toBe('/quizzes/q2');
  });

  it.each([
    { action: 'publish', says: 'publishUnknown' },
    { action: 'unpublish', says: 'unpublishUnknown' },
    { action: 'delete', says: 'deleteUnknown' },
  ])('#638: $action without an answer, the page open: says the result is not known', async ({ action, says }) => {
    quiz = { ...base, state: action === 'unpublish' ? 'published' : 'draft' };
    reply = (key) => {
      if (!/^(POST|DELETE) /.test(key)) return undefined;
      throw new TypeError('Failed to fetch');
    };
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1'));
    await user.click(await screen.findByRole('button', { name: t(`detail.teacher.${action}`) }));
    if (action !== 'publish') {
      const dialog = await screen.findByRole('alertdialog');
      await user.click(within(dialog).getByRole('button', { name: t(`detail.teacher.${action}`) }));
    }
    expect(await screen.findByText(t(`detail.teacher.left.${says}`))).toBeTruthy();
    expect(screen.getByText(t('detail.teacher.checkState'))).toBeTruthy();
    expect(screen.queryByText(t('detail.teacher.actionFailed'))).toBeNull();
  });

  it.each([
    { action: 'publish', says: 'notPublished', unknown: false },
    { action: 'publish', says: 'publishUnknown', unknown: true },
    { action: 'unpublish', says: 'notUnpublished', unknown: false },
    { action: 'unpublish', says: 'unpublishUnknown', unknown: true },
    { action: 'delete', says: 'notDeleted', unknown: false },
    { action: 'delete', says: 'deleteUnknown', unknown: true },
    { action: 'delete', says: 'gone', unknown: false },
  ])('#616: $action failing after the teacher left says $says', async ({ action, says, unknown }) => {
    quiz = { ...base, state: action === 'unpublish' ? 'published' : 'draft' };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    reply = (key) => {
      if (key === 'GET /api/quizzes/q2') return json({ ...base, id: 'q2', name: 'Lebka' });
      if (!/^(POST|DELETE) /.test(key)) return undefined;
      return gate.then(() => {
        if (unknown) throw new TypeError('Failed to fetch');
        return says === 'gone'
          ? json({ type: 'x', title: 'x', status: 404, code: 'NOT_FOUND' }, 404)
          : json({ type: 'x', title: 'x', status: 409, code: 'VERSION_CONFLICT' }, 409);
      }) as unknown as Response;
    };
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q2'));
    await screen.findByRole('heading', { level: 1, name: 'Lebka' });
    await act(async () => void (await goTo('/quizzes/q1')));
    await screen.findByRole('heading', { level: 1, name: 'Kosti stehna' });
    await user.click(await screen.findByRole('button', { name: t(`detail.teacher.${action}`) }));
    if (action !== 'publish') {
      const dialog = await screen.findByRole('alertdialog');
      await user.click(within(dialog).getByRole('button', { name: t(`detail.teacher.${action}`) }));
    }
    await waitFor(() => expect(writes()).toHaveLength(1));
    await act(async () => void (await goTo('/quizzes/q2')));
    vi.mocked(showToast).mockClear();
    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(vi.mocked(showToast).mock.calls).toStrictEqual([
      [
        {
          tone: 'warning',
          title: says === 'gone' ? i18n.t('errors:NOT_FOUND') : t(`detail.teacher.left.${says}`),
          description: 'Kosti stehna',
        },
      ],
    ]);
    // The other quiz's page shows nothing of it.
    expect(screen.queryByText(t('detail.teacher.actionFailed'))).toBeNull();
  });

  it('QUIZ_NEEDS_REPAIR: a published quiz with findings shows the warning with the question numbers', async () => {
    quiz = {
      ...base,
      state: 'published',
      issues: [{ pointer: '/questions/1/modelId', code: 'MODEL_NOT_PUBLISHED' }],
    };
    reply = () => undefined;
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByText(t('detail.teacher.repair.titlePublished'))).toBeTruthy();
    expect(
      screen.getByText(
        t('detail.teacher.repair.item', { number: 2, problem: t('detail.teacher.repair.modelNotPublished') }),
      ),
    ).toBeTruthy();
  });

  it('a draft with an unpublished model: the line leads to the model, nothing says it is gone', async () => {
    quiz = {
      ...base,
      questions: [{ type: 'TEXTURE_CLICK', modelId: 'm9' }],
      issues: [{ pointer: '/questions/0/modelId', code: 'MODEL_NOT_PUBLISHED' }],
    };
    reply = () => undefined;
    render(remote(i18n, '/quizzes/q1'));
    const line = t('detail.teacher.repair.item', { number: 1, problem: t('detail.teacher.repair.modelNotPublished') });
    expect((await screen.findByRole('link', { name: line })).getAttribute('href')).toBe('/models/m9');
    expect(screen.getByText(t('detail.teacher.repair.textDraft'))).toBeTruthy();
    expect(screen.queryByText(/už není dostupná/)).toBeNull();
  });

  it("Změnit vlastníka is the admin's: the owner teacher of a published quiz does not have it", async () => {
    quiz = { ...base, state: 'published' };
    reply = () => undefined;
    render(remote(i18n, '/quizzes/q1'));
    await screen.findByRole('button', { name: t('detail.teacher.unpublish') });
    expect(screen.queryByRole('button', { name: t('detail.owner.button') })).toBeNull();
  });

  it("another teacher's quiz has no management buttons", async () => {
    quiz = { ...base, ownerId: 'dana-sub', state: 'published' };
    reply = () => undefined;
    render(remote(i18n, '/quizzes/q1'));
    await screen.findByRole('heading', { level: 1, name: 'Kosti stehna' });
    expect(screen.queryByRole('button', { name: t('detail.teacher.unpublish') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('detail.teacher.delete') })).toBeNull();
    expect(screen.queryByRole('link', { name: t('detail.teacher.edit') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('detail.owner.button') })).toBeNull();
  });
});

describe('quiz detail: a teacher may take a published quiz too (quiz.take, #382)', () => {
  it('the owner: Spustit kvíz to the player and the used attempts, next to the management actions', async () => {
    quiz = { ...base, state: 'published', maxAttempts: 3, timeLimit: 15 };
    attempts = { quizId: 'q1', attemptsUsed: 1, maxAttempts: 3, running: null };
    reply = () => undefined;
    render(remote(i18n, '/quizzes/q1'));
    const start = await screen.findByRole('link', { name: t('detail.start.button') });
    expect(start.getAttribute('href')).toBe('/quizzes/q1/attempt');
    expect(screen.getByText(t('detail.start.hint', { minutes: 15 }))).toBeTruthy();
    expect(screen.getByText(new RegExp(t('detail.facts.attemptsUsed', { used: 1 })))).toBeTruthy();
    expect(screen.getByRole('button', { name: t('detail.teacher.unpublish') })).toBeTruthy();
    expect(screen.getByRole('link', { name: t('detail.teacher.edit') })).toBeTruthy();
  });

  it("another teacher's published quiz: no management, but Spustit kvíz", async () => {
    quiz = { ...base, ownerId: 'dana-sub', state: 'published' };
    reply = () => undefined;
    render(remote(i18n, '/quizzes/q1'));
    const start = await screen.findByRole('link', { name: t('detail.start.button') });
    expect(start.getAttribute('href')).toBe('/quizzes/q1/attempt');
    expect(screen.getByText(t('detail.facts.attemptsUnlimited'))).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('detail.teacher.edit') })).toBeNull();
  });

  it('a running attempt offers Pokračovat with its progress', async () => {
    quiz = { ...base, state: 'published' };
    attempts = { quizId: 'q1', attemptsUsed: 1, running: { attemptId: 'a1', answeredCount: 1, questionCount: 2 } };
    reply = () => undefined;
    render(remote(i18n, '/quizzes/q1'));
    const resume = await screen.findByRole('link', { name: t('detail.start.resume') });
    expect(resume.getAttribute('href')).toBe('/quizzes/q1/attempt');
    expect(screen.getByText(t('detail.start.resumeInfo', { answered: 1, total: 2 }))).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('detail.start.button') })).toBeNull();
  });

  it('all attempts used: no start, the limit is said', async () => {
    quiz = { ...base, state: 'published', maxAttempts: 2 };
    attempts = { quizId: 'q1', attemptsUsed: 2, maxAttempts: 2, running: null };
    reply = () => undefined;
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByText(t('detail.start.limitReached'))).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('detail.start.button') })).toBeNull();
  });

  it('a quiz that needs repair (R43): the warning, but no Spustit kvíz the server would refuse', async () => {
    quiz = { ...base, state: 'published', issues: [{ pointer: '/questions/0/modelId', code: 'MODEL_NOT_PUBLISHED' }] };
    reply = () => undefined;
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByText(t('detail.teacher.repair.titlePublished'))).toBeTruthy();
    await waitFor(() => expect(attemptReads()).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText(t('common.loading'))).toBeNull());
    expect(screen.queryByRole('link', { name: t('detail.start.button') })).toBeNull();
    expect(screen.getByText(t('detail.facts.attemptsUnlimited'))).toBeTruthy();
  });

  it('a quiz that needs repair still offers Pokračovat for a running attempt (the server resumes it first)', async () => {
    quiz = { ...base, state: 'published', issues: [{ pointer: '/questions/0/modelId', code: 'MODEL_NOT_PUBLISHED' }] };
    attempts = { quizId: 'q1', attemptsUsed: 1, running: { attemptId: 'a1', answeredCount: 1, questionCount: 2 } };
    reply = () => undefined;
    render(remote(i18n, '/quizzes/q1'));
    const resume = await screen.findByRole('link', { name: t('detail.start.resume') });
    expect(resume.getAttribute('href')).toBe('/quizzes/q1/attempt');
    expect(screen.queryByRole('link', { name: t('detail.start.button') })).toBeNull();
  });

  it('while the attempt state loads: a labelled placeholder, the actions are there', async () => {
    quiz = { ...base, state: 'published' };
    let release: () => void = () => undefined;
    reply = (key) => {
      if (key !== 'GET /api/attempts?quizId=q1') return undefined;
      return new Promise<Response>((resolve) => {
        release = () => resolve(json(attempts));
      }) as unknown as Response;
    };
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByText(t('common.loading'))).toBeTruthy();
    expect(screen.getByRole('button', { name: t('detail.teacher.unpublish') })).toBeTruthy();
    release();
    expect(await screen.findByRole('link', { name: t('detail.start.button') })).toBeTruthy();
  });

  it('a failed attempt state: a warning instead of the start, the actions stay', async () => {
    quiz = { ...base, state: 'published' };
    reply = (key) =>
      key === 'GET /api/attempts?quizId=q1'
        ? json({ type: 'x', title: 'x', status: 500, code: 'INTERNAL' }, 500)
        : undefined;
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByText(t('detail.attemptsState.error'), {}, { timeout: 10_000 })).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('detail.start.button') })).toBeNull();
    expect(screen.getByRole('button', { name: t('detail.teacher.unpublish') })).toBeTruthy();
    expect(screen.getByRole('link', { name: t('detail.teacher.edit') })).toBeTruthy();
  });
});

describe('#638: a read in the background that fails keeps the loaded quiz', () => {
  const readAgain = async (status: number) => {
    quiz = { ...base };
    reply = () => undefined;
    const client = testQueryClient();
    render(remote(i18n, '/quizzes/q1', client));
    await screen.findByRole('heading', { level: 1, name: 'Kosti stehna' });
    reply = (key) =>
      key === 'GET /api/quizzes/q1' ? json({ type: 'x', title: 'x', status, code: 'X' }, status) : undefined;
    await act(async () => {
      await client.refetchQueries();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  };

  it.each([500, 503])('%s: the page stays', async (status) => {
    await readAgain(status);
    expect(screen.getByRole('heading', { level: 1, name: 'Kosti stehna' })).toBeTruthy();
    expect(screen.queryByText(i18n.t('common:unavailable.title'))).toBeNull();
  });

  it.each([403, 404])('%s: the quiz is not there any more', async (status) => {
    await readAgain(status);
    expect(await screen.findByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1, name: 'Kosti stehna' })).toBeNull();
  });
});

describe('one request per press, and a refusal is said', () => {
  const open = async () => {
    reply = () => undefined;
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1'));
    await screen.findByRole('button', { name: t('detail.teacher.delete') });
    return user;
  };
  const pressedTwice = async (button: () => HTMLElement) => {
    const writes = heldWrites();
    fireEvent.click(button());
    fireEvent.click(button());
    await waitFor(() => expect(writes.sent).toHaveLength(1));
    await writes.refuse();
    expect(await screen.findByText(i18n.t('errors:NOT_PERMITTED'))).toBeTruthy();
    expect(writes.sent).toHaveLength(1);
  };
  const inDialog = (name: string) => () => within(screen.getByRole('alertdialog')).getByRole('button', { name });

  it('publishing', async () => {
    quiz = { ...base };
    await open();
    await pressedTwice(() => screen.getByRole('button', { name: t('detail.teacher.publish') }));
  });

  it('unpublishing', async () => {
    quiz = { ...base, state: 'published' };
    const user = await open();
    await user.click(screen.getByRole('button', { name: t('detail.teacher.unpublish') }));
    await screen.findByRole('alertdialog');
    await pressedTwice(inDialog(t('detail.teacher.unpublish')));
  });

  it('deleting', async () => {
    quiz = { ...base };
    const user = await open();
    await user.click(screen.getByRole('button', { name: t('detail.teacher.delete') }));
    await screen.findByRole('alertdialog');
    await pressedTwice(inDialog(t('detail.teacher.delete')));
  });

  it('QZ-071: a refused publish of an unfinished draft lists what is missing, each leading to its field', async () => {
    quiz = { ...base };
    reply = (key) =>
      key === 'POST /api/quizzes/q1/publish'
        ? json(
            {
              type: 'x',
              title: 'x',
              status: 422,
              code: 'VALIDATION_FAILED',
              errors: [
                { pointer: '/description', code: 'QUIZ_DESCRIPTION_EMPTY' },
                { pointer: '/questions/1/questionText', code: 'QUESTION_TEXT_EMPTY', params: { question: 2 } },
              ],
            },
            422,
          )
        : undefined;
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1'));
    await user.click(await screen.findByRole('button', { name: t('detail.teacher.publish') }));
    const description = await screen.findByRole('link', {
      name: i18n.t('quiz-editor:findings.QUIZ_DESCRIPTION_EMPTY'),
    });
    expect(description.getAttribute('href')).toBe('/quizzes/q1/edit');
    // This page has no fields to correct: it says that the draft is not finished.
    expect(screen.getByText(t('detail.teacher.unfinished'))).toBeTruthy();
    expect(screen.queryByText(i18n.t('errors:VALIDATION_FAILED'))).toBeNull();
    const question = screen.getByRole('link', {
      name: i18n.t('quiz-editor:findings.QUESTION_TEXT_EMPTY', { question: 2 }),
    });
    await user.click(question);
    expect(currentLocation()).toBe('/quizzes/q1/edit');
    expect(currentState()).toEqual({ field: '/questions/1/questionText' });
  });
});

describe('the results of a colleague’s quiz stay with its owner', () => {
  const show = async (patch: Record<string, unknown>) => {
    quiz = { ...base, state: 'published', ...patch };
    reply = () => undefined;
    render(remote(i18n, '/quizzes/q1'));
    await screen.findByRole('heading', { level: 1, name: 'Kosti stehna' });
  };
  const anyNote = () => screen.queryByText(/Výsledky studentů vidí jen|Only the quiz’s owner/);

  it('says so with the owner’s name, also after a change of the owner', async () => {
    await show({ ownerId: 'eva-sub', creatorId: 'dana-sub', creatorName: 'Dana', ownerName: 'Eva' });
    expect(screen.getByText(t('detail.teacher.resultsOwner.named', { name: 'Eva' }))).toBeTruthy();
  });

  it('says it without a name where the owner is not known', async () => {
    await show({ ownerId: 'eva-sub', creatorId: 'dana-sub', creatorName: 'Dana', ownerName: null });
    const note = screen.getByText(t('detail.teacher.resultsOwner.unnamed'));
    // A line of the page's body, not among the header's actions, which would narrow it to a word a line.
    const panel = screen.getByRole('heading', { name: t('detail.about') }).closest('section')!;
    expect(note.parentElement).toBe(panel.parentElement!.parentElement);
  });

  it('says nothing to the owner', async () => {
    await show({});
    expect(anyNote()).toBeNull();
  });
});

describe('QZ-080: the way to try a quiz', () => {
  const tryLink = () => screen.queryByRole('link', { name: t('detail.teacher.try') });
  const open = async (over: Record<string, unknown>) => {
    quiz = { ...base, ...over };
    reply = () => undefined;
    render(remote(i18n, '/quizzes/q1'));
    await screen.findByRole('heading', { level: 1, name: 'Kosti stehna' });
  };

  it('the owner has it on a draft and on a published quiz', async () => {
    for (const state of ['draft', 'published']) {
      await open({ state });
      expect(tryLink()!.getAttribute('href')).toBe('/quizzes/q1/trial');
      cleanup();
    }
  });

  it('another teacher has it on a published quiz only', async () => {
    await open({ state: 'published', ownerId: 'dana-sub' });
    expect(tryLink()).toBeTruthy();
    cleanup();
    await open({ state: 'draft', ownerId: 'dana-sub' });
    expect(tryLink()).toBeNull();
  });
});
