// @vitest-environment jsdom
// An attempt left with an answer the server does not have and opened again once its time is up, in a browser that keeps
// no answers (no local queue): the page left before is all that holds it.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import type { Attempt } from '@mish/api-client/assessment';
import { AttemptView } from '../../src/player/AttemptView';
import type { AttemptSource } from '../../src/player/source';
import { Submission } from '../../src/player/submission';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, Page } from '../render';
import { attempt, result, timing } from './fakeApi';

await import('../../src/player/EndingDialog');

let i18n: I18n;
beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('bart-sub', ['student'], 'Bart')).restore();
});
afterEach(() => {
  cleanup();
  Submission.dropAll();
});

it('the answer goes with the automatic submission, and is named when it came too late', async () => {
  const source = {
    read: vi.fn<AttemptSource['read']>(async () => attempt()),
    save: vi.fn<AttemptSource['save']>(() => Promise.reject(new TypeError('Failed to fetch'))),
    submit: vi.fn<AttemptSource['submit']>(async () => ({ ...result({ completion: 'expired' }), notCounted: ['q1'] })),
  };
  const view = (opened: Attempt) => (
    <I18nextProvider i18n={i18n}>
      <AttemptView
        Page={Page}
        attempt={opened}
        queue={null}
        source={source}
        onResult={() => undefined}
        onLeft={() => undefined}
      />
    </I18nextProvider>
  );
  const first = render(view(attempt()));
  await act(async () => void fireEvent.click(screen.getByRole('radio', { name: 'Tibia' })));
  first.unmount();
  render(view(attempt(timing(0))));
  expect((await screen.findByTestId('uncounted')).textContent).toBe(
    i18n.t('quiz-player:player.lost.list', { count: 1, numbers: '1' }),
  );
  expect(source.submit.mock.calls.map(([body]) => body.answers)).toEqual([
    [{ questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId: 'a2' } }],
  ]);
});
