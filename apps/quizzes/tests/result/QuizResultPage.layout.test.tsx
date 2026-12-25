// @vitest-environment jsdom
// #613 R26, R62: the result in the attempt's layout: one bar with the numbers and the score, "Předchozí" / "Další" at the
// foot, and a question on a model with its scene (beside it from 64rem, under its answer narrower). One scene at a time.
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, warmUp } from '../render';
import { fakeApi, json, result } from '../player/fakeApi';

vi.mock('@mish/3d-viewer', () => ({
  fromQuizModel: (model: { modelId: string }) => ({ model: { id: model.modelId }, areas: [], name: null }),
  ModelViewer: () => <div data-testid="viewer" />,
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
    matches: wide && query === '(width >= 64rem)',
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
});
