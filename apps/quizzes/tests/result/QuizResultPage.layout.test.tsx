// @vitest-environment jsdom
// #613 R26, R62: the result in the attempt's layout: one bar with the numbers and the score, "Předchozí" / "Další" at the
// foot, and a question on a model with its scene (beside it from 64rem, under its answer narrower). One scene at a time.
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { goTo, loadI18n, remote, warmUp } from '../render';
import { fakeApi, json, result } from '../player/fakeApi';

vi.mock('@mish/3d-viewer', () => ({
  fromQuizModel: (model: { modelId: string }) => ({ model: { id: model.modelId }, areas: [], name: null }),
  // Full screen by a button, told to the page as the viewer tells it.
  ModelViewer: ({ onFullscreenChange }: { onFullscreenChange?: (active: boolean) => void }) => (
    <div data-testid="viewer">
      <button
        type="button"
        onClick={(event) => {
          const full = event.currentTarget.toggleAttribute('data-fullscreen');
          onFullscreenChange?.(full);
        }}
      >
        full
      </button>
    </div>
  ),
}));
await import('../../src/player/TextureScene');

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-player:${key}`, options);
const PATH = '/quizzes/results/r1';
const data = result();
const at = data.items.findIndex((item) => item.question.type === 'TEXTURE_CLICK');
const item = data.items[at]!;
const serve = (body = data) => vi.stubGlobal('fetch', fakeApi({ 'GET /api/results/r1': () => json(body) }).api);
const wideWindow = (wide: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: wide && query.startsWith('(width >= 64rem)'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
const open = async () => {
  const user = userEvent.setup();
  const step = item.outcome === 'correct' ? 'Correct' : item.outcome === 'incorrect' ? 'Incorrect' : 'Unanswered';
  const name = t(`result.step${step}`, { n: at + 1 });
  await user.click(await screen.findByRole('button', { name }));
  await screen.findByTestId('viewer');
  return screen.findByRole('article');
};
const before = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('bart-sub', ['student'], 'Bart')).restore();
  serve();
  await warmUp(i18n, PATH);
});
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ getExtension: () => null } as never);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the layout of a result', () => {
  it('one bar with the name, the numbers and on a question the score; the student’s name on another’s result', async () => {
    serve({ ...data, userName: 'Bart Simpson' });
    render(remote(i18n, PATH));
    const bar = (await screen.findByRole('navigation', { name: t('result.parts') })).closest('[data-bar]')!;
    expect(bar.querySelector('h1')).toBeTruthy();
    expect(within(bar as HTMLElement).getByText(t('result.student', { name: 'Bart Simpson' }))).toBeTruthy();
    const score = t('result.totalScoreValue', { score: data.totalScore, max: data.maxScore });
    expect(within(bar as HTMLElement).queryByText(score)).toBeNull();
    const foot = screen.getByRole('button', { name: t('result.next') }).closest('[data-foot]');
    expect(foot).toBeTruthy();
    await open();
    expect(within(bar as HTMLElement).getByText(score)).toBeTruthy();
  });

  it('narrow: the scene stands in the question, under its answer; one scene only', async () => {
    wideWindow(false);
    serve();
    render(remote(i18n, PATH));
    const article = await open();
    const scene = screen.getByRole('region', { name: t('result.scene') });
    expect(article.contains(scene)).toBe(true);
    expect(before(within(article).getByText(t('result.answer')), scene)).toBe(true);
    expect(screen.getAllByTestId('viewer')).toHaveLength(1);
  });

  it('wide: the scene stands beside the question, and leaves with it', async () => {
    wideWindow(true);
    serve();
    render(remote(i18n, PATH));
    const article = await open();
    const scene = screen.getByRole('region', { name: t('result.scene') });
    expect(article.contains(scene)).toBe(false);
    expect(scene.closest('[data-stage]')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: t('result.summaryStep') }));
    expect(screen.queryByTestId('viewer')).toBeNull();
  });

  it('a scene in full screen stays where it is when the window narrows, and moves after it', async () => {
    let wide = true;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() {
        return wide && query.startsWith('(width >= 64rem)');
      },
      media: query,
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    }));
    serve();
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    const article = await open();
    const scene = screen.getByRole('region', { name: t('result.scene') });
    const full = screen.getByRole('button', { name: 'full' });
    await user.click(full);
    wide = false;
    act(() => listeners.forEach((listener) => listener()));
    expect(scene.closest('[data-stage]')).toBeTruthy();
    await user.click(full);
    // Two frames after full screen (useWideColumns).
    await waitFor(() => expect(article.contains(scene)).toBe(true));
    expect(document.activeElement).toBe(full);
  });

  const next = () => screen.getByRole('button', { name: t('result.next') });
  const prompt = () => document.querySelector('[data-prompt]');

  it('Next and a number put the keyboard on the question; the next question’s text is a new box', async () => {
    serve();
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await screen.findByRole('navigation', { name: t('result.parts') });
    await user.click(next());
    expect(document.activeElement?.id).toBe('quiz-step');
    // A long text scrolled down must not leave the next one scrolled, and its reach by keyboard is counted again.
    const first = prompt();
    await user.click(next());
    expect(prompt()).not.toBe(first);
    expect(document.activeElement?.id).toBe('quiz-step');
    await user.click(screen.getByRole('button', { name: t('result.summaryStep') }));
    expect(document.activeElement?.id).toBe('quiz-step');
  });

  it('another result in the same page starts at its summary', async () => {
    const short = { ...data, id: 'r2', items: data.items.slice(0, 1) };
    vi.stubGlobal(
      'fetch',
      fakeApi({ 'GET /api/results/r1': () => json(data), 'GET /api/results/r2': () => json(short) }).api,
    );
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await screen.findByRole('navigation', { name: t('result.parts') });
    await user.click(next());
    await user.click(next());
    await act(async () => void (await goTo('/quizzes/results/r2')));
    expect(await screen.findByRole('heading', { level: 2, name: t('result.score') })).toBeTruthy();
  });
});
