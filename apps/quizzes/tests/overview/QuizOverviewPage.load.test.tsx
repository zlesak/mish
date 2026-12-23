// @vitest-environment jsdom
// The filter and the two analyses of the overview load on their own: each one that does not is a message in its place.
import { render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';

vi.mock('@mish/ui/notification', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mish/ui/notification')>();
  const failed = Object.assign(new Error('Loading chunk 3 failed.'), { name: 'ChunkLoadError' });
  return { ...actual, lazyRetry: () => actual.lazyRetry(() => Promise.reject(failed)) };
});

const overview = {
  quizId: 'q1',
  quizName: 'Femur',
  attemptCount: 1,
  studentCount: 1,
  averagePercentage: 50,
  distribution: [],
  questions: [],
};

it('keeps the numbers', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(overview)),
  );
  const i18n = await loadI18n();
  render(remote(i18n, '/quizzes/q1/results'));
  await waitFor(() =>
    expect(screen.queryAllByRole('button', { name: i18n.t('common:lazyFailed.retry') })).toHaveLength(3),
  );
  expect(screen.getByText(i18n.t('quiz-results:overview.summary.attempts'))).toBeDefined();
});
