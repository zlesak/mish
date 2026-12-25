// @vitest-environment jsdom
// #724, #613: without WebGL 2 the result's layout has the question's message and no scene, beside it or in it.
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';
import { fakeApi, json, result } from '../player/fakeApi';

vi.mock('../../src/player/TextureScene', () => ({ default: () => <div data-testid="viewer" /> }));

const data = result();
const at = data.items.findIndex((item) => item.question.type === 'TEXTURE_CLICK');

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the layout of a result without WebGL 2', () => {
  it('leaves the stage beside the question empty', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(width >= 64rem)',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const i18n = await loadI18n();
    await fakeAuth(tokensFor('bart-sub', ['student'], 'Bart')).restore();
    vi.stubGlobal('fetch', fakeApi({ 'GET /api/results/r1': () => json(data) }).api);
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/results/r1'));
    await screen.findByRole('navigation', { name: i18n.t('quiz-player:result.parts') });
    for (let step = 0; step <= at; step += 1)
      await user.click(screen.getByRole('button', { name: i18n.t('quiz-player:result.next') }));
    expect(await screen.findByTestId('viewer')).toBeTruthy();
    expect(screen.getByRole('article').contains(screen.getByTestId('viewer'))).toBe(true);
    expect(document.querySelector('[data-stage]')?.childElementCount).toBe(0);
    expect(screen.queryByText(i18n.t('quiz-player:result.sceneHint'))).toBeNull();
  });
});
