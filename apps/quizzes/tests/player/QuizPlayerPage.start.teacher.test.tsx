// @vitest-environment jsdom
// The start screen of the attempt page as the teacher `alice` meets it (#714): like the detail, no button for a quiz
// that the server would not start.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, warmUp } from '../render';
import { fakeApi, json } from './fakeApi';

let i18n: I18n;
const q = (key: string) => i18n.t(`quizzes:${key}`);
const PATH = '/quizzes/quiz1/attempt';

function api(over: { state?: string; issues?: unknown[] } = {}) {
  const fake = fakeApi({
    'GET /api/attempts': () => json({ quizId: 'quiz1', attemptsUsed: 0, maxAttempts: null, running: null }),
    'GET /api/quizzes/quiz1': () =>
      json({ id: 'quiz1', name: 'Kosti stehna', state: 'published', timeLimit: 20, issues: [], ...over }),
  });
  vi.stubGlobal('fetch', fake.api);
  return fake;
}

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'Alice')).restore();
  api();
  await warmUp(i18n, PATH);
});
afterEach(cleanup);

it.each([
  { what: 'a draft', quiz: { state: 'draft' }, says: 'detail.teacher.state.draft' },
  {
    what: 'a quiz that needs repair',
    quiz: { issues: [{ code: 'AREA_NOT_FOUND', pointer: '/questions/0' }] },
    says: 'detail.teacher.repair.titlePublished',
  },
])('$what: says so and offers no start', async ({ quiz, says }) => {
  const fake = api(quiz);
  render(remote(i18n, PATH));
  expect(await screen.findByText(q(says))).toBeTruthy();
  expect(screen.queryByRole('button', { name: q('detail.start.button') })).toBeNull();
  expect(screen.queryByText(/začne odpočítávat/)).toBeNull();
  expect(fake.callsTo('POST', '/api/attempts')).toHaveLength(0);
});

it('a published quiz without findings offers the start', async () => {
  api();
  render(remote(i18n, PATH));
  expect(await screen.findByRole('button', { name: q('detail.start.button') })).toBeTruthy();
});
