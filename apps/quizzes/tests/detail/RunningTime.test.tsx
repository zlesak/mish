// @vitest-environment jsdom
// #1058: the time left on the quiz's page counts down from when the answer arrived, not from when its chunk did.
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import RunningTime from '../../src/detail/RunningTime';
import { playerClock } from '../../src/player/countdown';
import { loadI18n } from '../render';

let i18n: I18n;
let now = 0;
beforeAll(async () => {
  i18n = await loadI18n();
});
beforeEach(() => {
  now = 100_000;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.spyOn(playerClock, 'now').mockImplementation(() => now);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const page = (remainingSeconds: number, answeredAt: number) => (
  <I18nextProvider i18n={i18n}>
    <RunningTime remainingSeconds={remainingSeconds} answeredAt={answeredAt} />
  </I18nextProvider>
);
const left = (time: string) => screen.queryByText(i18n.t('quiz-player:player.resume.time', { time }));
const pass = (seconds: number) =>
  act(() => {
    now += seconds * 1000;
    vi.advanceTimersByTime(seconds * 1000);
  });

describe('#1058 the time left of a running attempt', () => {
  it('counts from the arrival of the answer, goes down, follows a newer answer and ends in words', () => {
    const view = render(page(70, now - 10_000));
    expect(left('1:00')).not.toBeNull();
    pass(1);
    expect(left('0:59')).not.toBeNull();
    view.rerender(page(5, now));
    expect(left('0:05')).not.toBeNull();
    for (let i = 0; i < 5; i += 1) pass(1);
    expect(screen.getByText(i18n.t('quiz-player:player.resume.timeUp'))).toBeTruthy();
  });
});
