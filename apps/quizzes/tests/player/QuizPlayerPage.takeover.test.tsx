// @vitest-environment jsdom
// Another person signs in while a submission of the student `bart` waits for its next try (#616). The page is given up
// for good (@mish/auth), so this has a file of its own.
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, expect, it, vi } from 'vitest';
import { getAuthClient } from '@mish/auth';
import { showToast } from '@mish/ui/toast';
import { playerClock } from '../../src/player/countdown';
import { memoryStore, queueBackend } from '../../src/player/localQueue';
import { Submission } from '../../src/player/submission';
import { fakeAuth, tokensFor } from '../auth';
import { goTo, loadI18n, started, warmUp } from '../render';
import { attempt, fakeApi, json } from './fakeApi';

vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
  closeToast: vi.fn(),
}));

const PATH = '/quizzes/quiz1/attempt';

afterAll(() => {
  Submission.dropAll();
  cleanup();
});

it('nothing more is sent, what the student answered stays stored as theirs, and the page is left', async () => {
  const i18n = await loadI18n();
  const auth = fakeAuth(tokensFor('bart-sub', ['student'], 'Bart'));
  await auth.restore();
  let now = 1_000_000;
  vi.spyOn(playerClock, 'now').mockImplementation(() => now);
  const store = memoryStore();
  vi.spyOn(queueBackend, 'open').mockReturnValue(store);
  const lost = () => Promise.reject(new TypeError('Failed to fetch'));
  const fake = fakeApi({
    'GET /api/attempts': () => json({ quizId: 'quiz1', attemptsUsed: 0, maxAttempts: null, running: null }),
    'POST /api/attempts': () => json(attempt(), 201),
    'PUT /api/attempts/a1/answers/q1': lost,
    'POST /api/attempts/a1/submit': lost,
  });
  vi.stubGlobal('fetch', fake.api);
  await warmUp(i18n, PATH);
  const user = userEvent.setup();
  render(started(i18n, PATH));
  await screen.findByText('Která kost je nejdelší?');
  const q1 = screen.getByRole('group', { name: /Která kost je nejdelší/ });
  await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
  now += 900_000;
  await vi.waitFor(() => expect(fake.callsTo('POST', '/api/attempts/a1/submit')).toHaveLength(1), { timeout: 4000 });
  await act(async () => void (await goTo('/quizzes/quiz9')));
  const sent = fake.calls.length;
  // What `bart` was told as he left; from here on nothing more is said.
  vi.mocked(showToast).mockClear();

  auth.port.completeSignin.mockResolvedValueOnce({
    tokens: tokensFor('dana-sub', ['student'], 'Dana'),
    returnTo: '/',
  });
  await act(async () => void (await getAuthClient().reauthenticate()));
  // Past the next tries of the submission (1 s) and of the unsaved answer.
  await act(() => new Promise((resolve) => setTimeout(resolve, 2500)));

  expect(fake.calls).toHaveLength(sent);
  expect([...store.records.values()]).toMatchObject([{ userId: 'bart-sub', entries: { q1: { seq: 1 } } }]);
  expect(showToast).not.toHaveBeenCalled();
  expect(auth.replace).toHaveBeenCalledWith('/dashboard');
  expect(document.body.style.display).toBe('none');
}, 30_000);
