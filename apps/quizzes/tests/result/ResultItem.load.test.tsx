// @vitest-environment jsdom
// The model of a texture question whose code does not arrive: the result stays, the message stands where it would be.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';
import { fakeApi, json, result } from '../player/fakeApi';

vi.mock('../../src/player/sceneImport', () => ({
  importTextureScene: () =>
    Promise.reject(Object.assign(new Error('Loading chunk 3 failed.'), { name: 'ChunkLoadError' })),
}));

it('keeps the question and offers a retry', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  // A browser that draws: the hint under the scene is for it.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ getExtension: () => null } as never);
  await fakeAuth(tokensFor('bart-sub', ['student'], 'Bart')).restore();
  const data = result();
  vi.stubGlobal('fetch', fakeApi({ 'GET /api/results/r1': () => json(data) }).api);
  const i18n = await loadI18n();
  render(remote(i18n, '/quizzes/results/r1'));
  const n = data.items.findIndex((item) => item.answer?.type === 'TEXTURE_CLICK') + 1;
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: new RegExp(`Otázka ${n},`) }));
  const scene = await screen.findByRole('region', { name: i18n.t('quiz-player:result.scene') });
  await within(scene).findByRole('button', { name: i18n.t('common:lazyFailed.retry') });
  expect(screen.getByRole('article')).toBeDefined();
  // #879: nothing that speaks of the model stays beside the message.
  await waitFor(() => expect(screen.queryByText(i18n.t('quiz-player:result.sceneHint'))).toBeNull());
  expect(screen.queryByText(i18n.t('quiz-player:result.sceneHintUnanswered'))).toBeNull();
});
