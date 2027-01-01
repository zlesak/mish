// @vitest-environment jsdom
// #613: what the layout does that jsdom cannot lay out, so the boxes are given: a focused control is brought out from
// under what covers the page's foot, a window too low for its text is marked, and Tab follows what is seen.
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AttemptColumns } from '../../src/player/AttemptColumns';

const box = (top: number, bottom: number) => ({ top, bottom, height: bottom - top }) as DOMRect;
const scrollBy = vi.fn();

beforeEach(() => {
  vi.stubGlobal('scrollBy', scrollBy);
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => {
    run();
    return 0;
  });
  // The keyboard's focus: jsdom does not tell it apart.
  const matches = Element.prototype.matches;
  vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
    return selector === ':focus-visible' ? true : matches.call(this, selector);
  });
});
afterEach(() => {
  cleanup();
  scrollBy.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = () =>
  render(
    <AttemptColumns bar="bar" messages={null} foot={<button type="button">next</button>} model={null} quizModel={false}>
      <button type="button">under</button>
    </AttemptColumns>,
  );

describe('the panel beside the model of a question (#995)', () => {
  const view = (model: string | null) => (
    <AttemptColumns bar="bar" messages="notice" foot="foot" model={model} quizModel>
      <button type="button">answer</button>
    </AttemptColumns>
  );
  const wide = () =>
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));

  it('is folded by the handle until another question is shown', () => {
    wide();
    const page = render(view('q1'));
    const layout = page.container.firstElementChild!;
    expect(screen.getByRole('separator')).toBeTruthy();
    act(() => screen.getByRole('button', { expanded: true }).click());
    expect(layout.hasAttribute('data-folded')).toBe(true);
    page.rerender(view('q2'));
    expect(layout.hasAttribute('data-folded')).toBe(false);
    page.rerender(view('q1'));
    expect(layout.hasAttribute('data-folded')).toBe(false);
  });

  it.each([
    ['a question without a model', null],
    ['one column', 'q1'],
  ])('has no edge: %s', (_, model) => {
    if (model === null) wide();
    render(view(model));
    expect(screen.queryByRole('separator')).toBeNull();
  });
});

describe('the layout of an attempt', () => {
  it('scrolls a focused control out from under the foot that sticks', () => {
    show();
    const foot = screen.getByRole('button', { name: 'next' }).parentElement!;
    foot.style.position = 'sticky';
    foot.getBoundingClientRect = () => box(600, 660);
    const under = screen.getByRole('button', { name: 'under' });
    under.getBoundingClientRect = () => box(590, 630);
    scrollBy.mockImplementationOnce(() => {
      under.getBoundingClientRect = () => box(560, 600);
    });
    act(() => under.focus());
    expect(scrollBy.mock.calls).toEqual([[0, 30]]);
  });

  it('leaves a control that nothing covers', () => {
    show();
    const under = screen.getByRole('button', { name: 'under' });
    under.getBoundingClientRect = () => box(100, 140);
    act(() => under.focus());
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it('marks a window too low for its text', () => {
    vi.stubGlobal('innerHeight', 300);
    const low = show();
    expect(low.container.firstElementChild!.hasAttribute('data-loose')).toBe(true);
    cleanup();
    vi.stubGlobal('innerHeight', 900);
    expect(show().container.firstElementChild!.hasAttribute('data-loose')).toBe(false);
  });

  it('Tab follows what is seen: Previous / Next before the scene, which stands beside them', () => {
    const page = show();
    const foot = page.container.querySelector('[data-foot]')!;
    const stage = page.container.querySelector('[data-viewer-fill]')!;
    expect(foot.compareDocumentPosition(stage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
