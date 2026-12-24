// @vitest-environment jsdom
// The session ends during an attempt and the user closes the re-login dialog: the player's own requests leave it closed.
// Its own file: the page's auth client keeps the ended session.
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAuthClient } from '@mish/auth';
import type { AnswerSave } from '@mish/api-client/assessment';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, started } from '../render';
import { attempt, fakeApi, json, problem, timing } from './fakeApi';

afterEach(() => cleanup());

describe('the session ends while the quiz is filled in', () => {
  it('a closed re-login dialog stays closed, and the waiting answers go out after signing in', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const i18n = await loadI18n();
    const auth = fakeAuth(tokensFor('bart-sub', ['student'], 'Bart'));
    await auth.restore();
    auth.port.refresh.mockRejectedValue(
      Object.assign(new Error('invalid_grant'), { name: 'ErrorResponse', error: 'invalid_grant' }),
    );
    let ended = true;
    const fake = fakeApi({
      'GET /api/attempts': () => json({ quizId: 'quiz1', attemptsUsed: 0, maxAttempts: null, running: null }),
      'POST /api/attempts': () => json(attempt(), 201),
      'GET /api/attempts/a1': () => json(attempt()),
      'PUT /api/attempts/a1/answers/q1': (call) =>
        ended
          ? problem(401, 'UNAUTHENTICATED')
          : json({ ...timing(900), questionId: 'q1', savedSeq: (call.body as AnswerSave).clientSeq }),
    });
    vi.stubGlobal('fetch', fake.api);
    const client = getAuthClient();
    const user = userEvent.setup();
    render(started(i18n, '/quizzes/quiz1/attempt'));
    await screen.findByText('Která kost je nejdelší?');
    // Under the shell's guard, which says so in the page.
    expect(document.querySelector('[data-require-role]')).not.toBeNull();
    const q1 = () => screen.getByRole('group', { name: /Která kost je nejdelší/ });
    const puts = () => fake.callsTo('PUT', '/api/attempts/a1/answers/q1');

    await user.click(within(q1()).getByRole('radio', { name: 'Tibia' }));
    await vi.waitFor(() => expect(client.getState().status).toBe('expired'), { timeout: 5000 });
    act(() => client.dismissReauthentication());
    const dismissed = { status: 'expired', dismissed: true };
    const sent = puts().length;
    const reads = fake.callsTo('GET', '/api/attempts/a1').length;

    // The retry comes after a second; a changed answer and a return to the window ask nothing either.
    await act(() => new Promise((resolve) => setTimeout(resolve, 1500)));
    await user.click(within(q1()).getAllByRole('radio')[0]!);
    act(() => void window.dispatchEvent(new Event('focus')));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(client.getState()).toMatchObject(dismissed);
    expect(puts()).toHaveLength(sent);
    expect(fake.callsTo('GET', '/api/attempts/a1')).toHaveLength(reads);

    // By now the next try is some seconds away (the delays double): signing in sends at once.
    await act(() => new Promise((resolve) => setTimeout(resolve, 3200)));
    ended = false;
    await act(async () => void (await client.reauthenticate()));
    await vi.waitFor(() => expect(puts().length).toBeGreaterThan(sent), { timeout: 500 });
  }, 15_000);
});
