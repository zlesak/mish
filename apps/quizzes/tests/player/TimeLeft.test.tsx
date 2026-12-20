// @vitest-environment jsdom
// The attempt's timer (#450, ASM-010, ASM-011): "Zbývá m:ss" every second, the time in words for screen readers, never
// announced by itself, and the last minute emphasised by more than colour. Fake timers drive the second exactly.
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { loadI18n } from '../render';
import { Countdown, playerClock } from '../../src/player/countdown';
import { QuizTimer } from '../../src/player/TimeLeft';

let i18n: I18n;
let en: I18n;
let pseudo: I18n;
beforeAll(async () => {
  i18n = await loadI18n();
  // Loaded with real timers (the tests run on fake ones).
  en = await createI18n({ language: 'en', namespaces: ['quiz-player'] });
  pseudo = await createI18n({ language: 'cs-XA', namespaces: ['quiz-player'] });
});
beforeEach(() => {
  vi.useFakeTimers();
  // The attempt's clock runs with the fake one.
  vi.spyOn(playerClock, 'now').mockImplementation(() => Date.now());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function timer(remainingSeconds: number, catalog: I18n = i18n) {
  const countdown = new Countdown({ remainingSeconds }, playerClock.now());
  render(
    <I18nextProvider i18n={catalog}>
      <QuizTimer countdown={countdown} />
    </I18nextProvider>,
  );
  return screen.getByRole('timer', { name: catalog.t('quiz-player:player.timer.label') });
}
/** What the student sees (the words for screen readers are hidden from the eye, the digits from the reader). */
const shown = (el: HTMLElement) => el.querySelector('[aria-hidden="true"]')!.textContent;
const tick = (ms = 1000) => act(() => void vi.advanceTimersByTime(ms));

describe('quiz timer (#450)', () => {
  it('ASM-010: the timer shows "Zbývá m:ss" and changes every second', () => {
    const el = timer(247);
    expect(shown(el)).toBe('Zbývá 4:07');
    tick();
    expect(shown(el)).toBe('Zbývá 4:06');
    tick();
    expect(shown(el)).toBe('Zbývá 4:05');
  });

  it('ASM-010: from an hour on the timer shows h:mm:ss', () => {
    const el = timer(3600);
    expect(shown(el)).toBe('Zbývá 1:00:00');
    tick();
    expect(shown(el)).toBe('Zbývá 59:59');
  });

  it('ASM-010: every second is shown once, from any phase of the second, down to 0:00', () => {
    const el = timer(61.73);
    const seen = [shown(el)];
    for (let i = 0; i < 70 * 4; i += 1) {
      tick(250);
      if (seen.at(-1) !== shown(el)) seen.push(shown(el));
    }
    const expected = Array.from({ length: 63 }, (_, i) => 62 - i).map(
      (s) => `Zbývá ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`,
    );
    expect(seen).toEqual(expected);
  });

  it('ASM-010: screen readers get the time in words and are not told every second (aria-live off)', () => {
    const el = timer(247);
    expect(el.getAttribute('aria-live')).toBe('off');
    expect(within(el).getByText('Zbývá 4 minuty 7 sekund')).toBeTruthy();
    tick(6000);
    expect(within(el).getByText('Zbývá 4 minuty 1 sekunda')).toBeTruthy();
    expect(el.getAttribute('aria-live')).toBe('off');
  });

  it('ASM-010: the words use the Czech plural forms and leave out the zero parts', () => {
    const words = (seconds: number) => {
      cleanup();
      const el = timer(seconds);
      return el.textContent!.replace(shown(el)!, '');
    };
    expect(words(3725)).toBe('Zbývá 1 hodina 2 minuty 5 sekund');
    expect(words(7200)).toBe('Zbývá 2 hodiny');
    expect(words(300)).toBe('Zbývá 5 minut');
    expect(words(61)).toBe('Zbývá 1 minuta 1 sekunda');
    expect(words(3)).toBe('Zbývá 3 sekundy');
    expect(words(0)).toBe('Zbývá 0 sekund');
  });

  it('ASM-010: the words follow the plural rules of en and of the pseudo-locale cs-XA (Czech rules)', () => {
    const words = (catalog: I18n, seconds: number) => {
      cleanup();
      const el = timer(seconds, catalog);
      return el.textContent!.replace(shown(el)!, '');
    };
    expect(words(en, 3661)).toBe('1 hour 1 minute 1 second left');
    expect(words(en, 7322)).toBe('2 hours 2 minutes 2 seconds left');
    expect(words(en, 247)).toBe('4 minutes 7 seconds left');
    expect(words(en, 0)).toBe('0 seconds left');
    expect(words(pseudo, 3661)).toBe('⟦Žbýývá ⟦1 hóóďíňáá⟧ ⟦1 mííňůťáá⟧ ⟦1 šěěkůňďáá⟧⟧');
    expect(words(pseudo, 7322)).toBe('⟦Žbýývá ⟦2 hóóďíňýý⟧ ⟦2 mííňůťýý⟧ ⟦2 šěěkůňďýý⟧⟧');
    expect(words(pseudo, 18_305)).toBe('⟦Žbýývá ⟦5 hóóďíň⟧ ⟦5 mííňůť⟧ ⟦5 šěěkůňď⟧⟧');
  });

  it('ASM-011: the last minute is emphasised, not by colour alone', () => {
    const el = timer(61);
    expect(el.hasAttribute('data-warn')).toBe(false);
    expect(el.querySelector('svg')).toBeNull();
    tick();
    expect(shown(el)).toBe('Zbývá 1:00');
    expect(el.hasAttribute('data-warn')).toBe(true);
    // A warning sign next to the digits, hidden from screen readers (the warning itself is announced once, ASM-011).
    expect(el.querySelector('svg')?.closest('[aria-hidden="true"]')).toBeTruthy();
  });
});
