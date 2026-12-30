// @vitest-environment jsdom
// #879: the code of the scene does not arrive during an attempt. The message stands in the model's place, and as with a
// model that fails to load, no hint and no letters stay beside it; an answer given stays.
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import type { TextureClickAttemptQuestion } from '@mish/api-client/assessment';
import { TextureInput } from '../../src/player/questions';

vi.mock('@mish/auth', () => ({ getAccessToken: async () => null }));
vi.mock('@mish/learning', () => ({ useLearningCollector: () => null }));
vi.mock('../../src/player/sceneImport', () => ({
  importTextureScene: () =>
    Promise.reject(Object.assign(new Error('Loading chunk 3 failed.'), { name: 'ChunkLoadError' })),
}));

const question = {
  type: 'TEXTURE_CLICK',
  questionId: 'q1',
  textureId: 't',
  model: { modelId: 'm', version: 1, fileId: 'f', textures: [] },
  letters: [{ letter: 'A', color: '#00ff00' }],
} as unknown as TextureClickAttemptQuestion;

it('takes the hint and the letters away with the scene', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ getExtension: () => null } as never);
  const i18n = await createI18n({ namespaces: ['quiz-player', 'common'] });
  const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-player:${key}`, options);
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <TextureInput
          question={question}
          answer={{ type: 'TEXTURE_CLICK', letter: 'A' }}
          onChange={vi.fn()}
          onDraft={vi.fn()}
          onFlush={vi.fn()}
        />
      </MemoryRouter>
    </I18nextProvider>,
  );
  await screen.findByRole('button', { name: i18n.t('common:lazyFailed.retry') });
  await waitFor(() => expect(screen.queryByRole('radio')).toBeNull());
  expect(screen.queryByText(t('player.texture.hint'))).toBeNull();
  expect(screen.queryByText(t('player.texture.lettersHint'))).toBeNull();
  expect(screen.getByText(t('player.texture.answered', { letter: 'A' }))).toBeTruthy();
});
