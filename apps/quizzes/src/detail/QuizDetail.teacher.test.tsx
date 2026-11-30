// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../test/auth';
import { currentLocation, loadI18n, remote } from '../test/render';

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
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const { pathname, search } = new URL(String(input), 'https://app');
  const key = `${init?.method ?? 'GET'} ${pathname}${search}`;
  const custom = reply(key);
  if (custom) return custom;
  if (key === 'GET /api/quizzes/q1') return json(quiz);
  return json({ type: 'about:blank', title: 'x', status: 404, code: 'NOT_FOUND' }, 404);
});
const writes = () =>
  fetchSpy.mock.calls
    .filter(([, init]) => init?.method && init.method !== 'GET')
    .map(([u, init]) => `${init!.method} ${u} ${String(init!.body ?? '')}`);

beforeAll(async () => {
  i18n = await loadI18n();
  await Promise.all([import('./QuizDetail'), import('@mish/ui/dialog')]);
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
});
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quizzes:${key}`, options);

describe('quiz detail for the owner teacher', () => {
  it('a draft: state, Upravit, Publikovat; no start button; reads the quiz with findings (getQuiz)', async () => {
    quiz = { ...base };
    reply = () => undefined;
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Kosti stehna' })).toBeTruthy();
    expect(screen.getByText(t('detail.teacher.state.draft'))).toBeTruthy();
    expect(screen.getByRole('link', { name: t('detail.teacher.edit') }).getAttribute('href')).toBe(
      '/quizzes/q1/upravit',
    );
    expect(screen.getByRole('link', { name: t('detail.teacher.results') }).getAttribute('href')).toBe(
      '/quizzes/q1/vysledky',
    );
    expect(screen.getByRole('button', { name: t('detail.teacher.publish') })).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('detail.start.button') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('detail.owner.button') })).toBeNull();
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
    expect(await screen.findByRole('heading', { level: 1, name: 'Přejmenovaný' })).toBeTruthy();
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
    const dialog = await screen.findByRole('alertdialog', { name: t('detail.teacher.deleteDialog.title') });
    await user.click(within(dialog).getByRole('button', { name: t('detail.teacher.delete') }));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes'));
    expect(writes()).toEqual(['DELETE /api/quizzes/q1?version=4 ']);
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
