// @vitest-environment jsdom
// #611: what the reader's choices in the interactive part send to the stage, with a scan's areas (made-up files).
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import type { StageSource } from '../../src/landing/stage';
import type * as StageViewModule from '../../src/landing/StageView';

type Props = Parameters<typeof StageViewModule.StageView>[0];
let stage: Props;
vi.mock('../../src/landing/StageView', () => ({
  StageView: (props: Props) => {
    stage = props;
    return null;
  },
}));
vi.mock('@mish/auth', () => ({ useAuth: () => ({ user: null }) }));
const { Interactive } = await import('../../src/landing/Interactive');

const source: StageSource = {
  scan: true,
  model: { url: '/model.glb', textureUrl: '/surface.webp' },
  areas: {
    textureUrl: '/areas.webp',
    list: [
      { key: 'caput femoris', color: '#111111' },
      { key: 'trochanter minor', color: '#222222' },
    ],
  },
};

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`landing:${key}`, values);
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const page = () => (
  <I18nextProvider i18n={i18n}>
    <Interactive heading={<h1>MISH</h1>} source={source} />
  </I18nextProvider>
);
/** The page with the live model drawn, unless asked otherwise. */
const show = (live = true) => {
  const shown = render(page());
  if (live) act(() => stage.onLive());
  return shown;
};
/** jsdom has no layout: every section is at the top, so the last one (the quiz) is the step on screen. */
const atStep = (id: string) => {
  for (const section of document.querySelectorAll<HTMLElement>('[data-scene]')) {
    const passed = ['intro', 'chapter', 'model', 'quiz'].indexOf(section.dataset['scene']!);
    const current = ['intro', 'chapter', 'model', 'quiz'].indexOf(id);
    section.getBoundingClientRect = () => ({ top: passed <= current ? 0 : 10_000 }) as DOMRect;
  }
  fireEvent.scroll(window);
};

describe('the interactive part', () => {
  it('asks for no click on a model before the model is drawn: the choices are there, disabled, so nothing moves', () => {
    show(false);
    const choices = () => [
      document.querySelector<HTMLButtonElement>('#model button')!.disabled,
      screen.getByRole('button', { name: 'collum femoris' }).getAttribute('aria-disabled') === 'true',
      screen.getByRole<HTMLButtonElement>('button', { name: 'A' }).disabled,
      screen.getByRole<HTMLInputElement>('checkbox').disabled,
    ];
    expect(choices()).toEqual([true, true, true, true]);
    fireEvent.click(screen.getByRole('button', { name: 'collum femoris' }));
    atStep('chapter');
    expect(stage.highlight).toBe('caput femoris');
    act(() => stage.onLive());
    expect(choices()).toEqual([false, false, false, false]);
  });

  it('says after a second that the model is loading, and after 20 s that the quiz goes on with names', () => {
    vi.useFakeTimers();
    show(false);
    // A model drawn at once flashes no message and announces none.
    act(() => {
      vi.advanceTimersByTime(999);
    });
    expect(stage.status).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(stage.status).toBe(t('stage.loading'));
    act(() => {
      vi.advanceTimersByTime(19_000);
    });
    expect(stage.status).toBe(t('stage.late'));
    act(() => stage.onLive());
    expect(stage.status).toBeNull();
    vi.useRealTimers();
  });

  const nameButton = () =>
    [...document.querySelectorAll('#quiz button')].find((button) => button.textContent === 'trochanter major');

  it('after 20 s without a model offers the names, and the letters when the model still comes', () => {
    vi.useFakeTimers();
    show(false);
    act(() => {
      vi.advanceTimersByTime(19_000);
    });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'A' }).disabled).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByRole('button', { name: 'A' })).toBeNull();
    expect(document.querySelector('#quiz button')!.hasAttribute('disabled')).toBe(false);
    expect(document.querySelector('#model button')).toBeNull();
    expect(stage.labels).toEqual([]);
    act(() => stage.onLive());
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'A' }).disabled).toBe(false);
    expect(nameButton()).toBeUndefined();
    vi.useRealTimers();
  });

  it('does not change the choices under the focus when the model comes late: letters from the restart', () => {
    vi.useFakeTimers();
    show(false);
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    const focused = document.querySelector<HTMLButtonElement>('#quiz button')!;
    act(() => focused.focus());
    act(() => stage.onLive());
    expect(document.activeElement).toBe(focused);
    expect(screen.queryByRole('button', { name: 'A' })).toBeNull();
    // The rest of the page has its choices on the model.
    expect(document.querySelector('#model button')).not.toBeNull();
    for (let question = 0; question < 3; question++) {
      fireEvent.click(document.querySelector('#quiz button')!);
      fireEvent.click(screen.getByRole('button', { name: t(question < 2 ? 'quiz.next' : 'quiz.finish') }));
    }
    fireEvent.click(screen.getByRole('button', { name: t('quiz.again') }));
    expect(screen.getByRole('button', { name: 'A' })).toBeDefined();
    vi.useRealTimers();
  });

  it('keeps the heading in sight where it is when the choices become names, and letters again', () => {
    vi.useFakeTimers();
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    const { container } = render(<main id="main-content">{page()}</main>);
    // jsdom has no layout: the quiz's heading is the one in sight, and its place is what the text above makes it.
    const [chapter, model, quiz] = [...container.querySelectorAll<HTMLElement>('h2')];
    for (const above of [container.querySelector('h1')!, chapter!, model!])
      above.getBoundingClientRect = () => ({ top: -500 }) as DOMRect;
    quiz!.getBoundingClientRect = () => ({ top: container.querySelector('#model button') ? 429 : 397 }) as DOMRect;
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(scrollBy.mock.calls).toEqual([[{ top: -32, behavior: 'instant' }]]);
    act(() => stage.onLive());
    expect(scrollBy.mock.calls.at(-1)).toEqual([{ top: 32, behavior: 'instant' }]);
    expect(scrollBy).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('gives scroll anchoring back when the page is left before a change it was switched off for', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
    const anchoring = () => document.documentElement.style.getPropertyValue('overflow-anchor');
    const { unmount } = show(false);
    const report = () => {
      act(() => stage.onUnavailable());
      frames.splice(0).forEach((frame) => frame(0));
    };
    report();
    // The same report again changes nothing, so no render follows the capture.
    report();
    report();
    expect(anchoring()).toBe('none');
    unmount();
    frames.splice(0).forEach((frame) => frame(0));
    expect(anchoring()).toBe('');
  });

  it('keeps the names once the reader has answered with one, also when the model comes', () => {
    vi.useFakeTimers();
    show(false);
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    fireEvent.click(document.querySelector('#quiz button')!);
    act(() => stage.onLive());
    expect(screen.queryByRole('button', { name: 'A' })).toBeNull();
    // A click on the bone would give the name asked for away.
    act(() => stage.onPick('trochanter minor'));
    expect(screen.getByRole('button', { name: t('quiz.next') })).toBeDefined();
    vi.useRealTimers();
  });

  it('is text in a low narrow window, where the stage is out of sight of the steps', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(width < 48rem) and (height < 24rem)',
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    show();
    expect(document.querySelector('#model button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'A' })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    // Both places where the choices would be say why they are not there.
    expect(screen.getAllByText(t('stage.tooSmall'))).toHaveLength(2);
  });

  it('says which answer is the right one after a wrong one, before the sentence about it', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'A' }));
    const message = document.querySelector('#quiz [role="status"]')!.textContent;
    const right = t('quiz.rightLetter', { letter: 'D', name: 'trochanter minor' });
    expect(message).toContain(right);
    expect(message.indexOf(right)).toBeLessThan(message.indexOf(t('quiz.why.trochanterMinor')));
    expect(screen.queryByText(t('stage.tooSmall'))).toBeNull();
  });

  it('has no button that does nothing before the script runs', () => {
    const container = document.createElement('div');
    container.innerHTML = renderToString(page());
    expect(
      container.querySelectorAll('button:not([disabled]), [role="button"]:not([aria-disabled="true"])'),
    ).toHaveLength(0);
  });

  it('brings the button to the next question into sight, and the score is read with the button under it', () => {
    const into = vi.fn();
    Element.prototype.scrollIntoView = into;
    show();
    for (let question = 0; question < 3; question++) {
      fireEvent.click(screen.getByRole('button', { name: 'A' }));
      const next = screen.getByRole('button', {
        name: t(question < 2 ? 'quiz.next' : 'quiz.finish'),
      });
      expect(into).toHaveBeenLastCalledWith({ block: 'nearest' });
      expect(into.mock.contexts.at(-1)).toBe(next);
      fireEvent.click(next);
    }
    const again = screen.getByRole('button', { name: t('quiz.again') });
    const described = document.getElementById(again.getAttribute('aria-describedby')!);
    expect(described?.textContent).toMatch(/3/);
  });

  it('goes back to the start of the quiz for a new question and for the score, when its start has scrolled away', () => {
    const into = vi.fn();
    Element.prototype.scrollIntoView = into;
    show();
    const step = document.querySelector<HTMLElement>('#quiz')!;
    let top = -120;
    step.getBoundingClientRect = () => ({ top }) as DOMRect;
    for (const name of ['quiz.next', 'quiz.next', 'quiz.finish', 'quiz.again'] as const) {
      if (name !== 'quiz.again') fireEvent.click(screen.getByRole('button', { name: 'A' }));
      into.mockClear();
      fireEvent.click(screen.getByRole('button', { name: t(name) }));
      expect(into.mock.calls).toEqual([[{ block: 'start', behavior: 'instant' }], [{ block: 'nearest' }]]);
      // Then what has the keyboard comes into sight: with large text it can be below the window even so.
      expect(into.mock.contexts).toEqual([step, document.activeElement]);
    }
    // The keyboard is on the first answer, which is read with the question.
    const first = screen.getByRole('button', { name: 'A' });
    expect(document.activeElement).toBe(first);
    expect(document.getElementById(first.getAttribute('aria-describedby')!)?.textContent).not.toBe('');
    // With the start of the step in sight nothing moves.
    fireEvent.click(first);
    top = 300;
    into.mockClear();
    fireEvent.click(screen.getByRole('button', { name: t('quiz.next') }));
    expect(into.mock.calls).toEqual([[{ block: 'nearest' }]]);
  });

  it('lists the areas of the data with their colours', () => {
    show();
    const chips = [...document.querySelectorAll('#model button')];
    expect(chips.map((chip) => chip.textContent)).toEqual(['caput femoris', 'trochanter minor']);
    expect(chips[0]!.querySelector('rect')!.getAttribute('fill')).toBe('#111111');
  });

  it('a term of the chapter and a chip of the list choose the highlighted area; the switch paints them all', () => {
    show();
    atStep('chapter');
    expect(stage.highlight).toBe('caput femoris');
    fireEvent.keyDown(screen.getByRole('button', { name: 'collum femoris' }), { key: 'Enter' });
    expect(stage.highlight).toBe('collum femoris');

    atStep('model');
    expect(stage.highlight).toBeNull();
    fireEvent.click(document.querySelector('#model button')!);
    expect(stage.highlight).toBe('caput femoris');
    fireEvent.click(screen.getByRole('checkbox'));
    expect(stage.paintAll).toBe(true);
  });

  it('a click on the model answers the quiz only with an area that is an option', () => {
    show();
    atStep('quiz');
    expect(stage.labels.map((label) => label.text)).toEqual(['A', 'B', 'C', 'D']);
    expect(stage.highlight).toBeNull();
    fireEvent.click(document.body);
    stage.onPick('facies poplitea');
    expect(screen.queryByText(t('quiz.correct'))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'A' }));
    expect(screen.getByRole('button', { name: t('quiz.optionWrong', { option: 'A' }) })).toBeTruthy();
    expect(stage.highlight).toBe('trochanter minor');
    expect(document.activeElement?.textContent).toBe(t('quiz.next'));
  });

  it('without a live model the choices become text and the quiz asks for names', () => {
    show();
    atStep('quiz');
    act(() => stage.onUnavailable());
    expect(document.querySelectorAll('#chapter [role="button"], #model button, #model input')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'caput femoris' }));
    expect(screen.getByText(t('quiz.notRight'))).toBeTruthy();
    expect(screen.getByRole('button', { name: t('quiz.optionCorrect', { option: 'trochanter minor' }) })).toBeTruthy();
  });

  it('with reduced motion the opening shot does not sway', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('reduced-motion'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    show();
    atStep('intro');
    expect(stage.shot.sway).toBe(false);
  });

  it('without reduced motion it sways', () => {
    show();
    atStep('intro');
    expect(stage.shot.sway).toBe(true);
  });
});
