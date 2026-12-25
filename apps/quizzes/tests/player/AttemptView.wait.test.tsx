// @vitest-environment jsdom
// #613: the viewer's code that takes long. The question on a model waits as the shell does (words that say so, and a
// reload), in the model's place; the letters stay usable meanwhile.
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import type { TextureClickAttemptQuestion } from '@mish/api-client/assessment';
import { TextureInput } from '../../src/player/questions';
import { SceneWaitContext } from '../../src/player/sceneStage';

vi.mock('@mish/auth', () => ({ getAccessToken: async () => null }));
vi.mock('@mish/learning', () => ({ useLearningCollector: () => null }));
// The code that never arrives.
vi.mock('../../src/player/TextureScene', () => ({
  default: () => {
    // How a component waits.
    throw new Promise(() => {});
  },
}));

afterEach(cleanup);

const question = {
  type: 'TEXTURE_CLICK',
  questionId: 'q1',
  textureId: 't',
  model: { modelId: 'm', version: 1, fileId: 'f', textures: [] },
  letters: [{ letter: 'A', color: '#00ff00' }],
} as unknown as TextureClickAttemptQuestion;

describe('the wait for the scene of a question', () => {
  it('is the shell’s, which offers a reload once it takes long', async () => {
    // WebGL 2 as far as the question asks.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ getExtension: () => null } as never);
    const i18n = await createI18n({ namespaces: ['quiz-player'] });
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <SceneWaitContext value={({ label }) => <button type="button">wait: {label}</button>}>
            <TextureInput
              question={question}
              answer={undefined}
              onChange={() => {}}
              onDraft={() => {}}
              onFlush={() => {}}
            />
          </SceneWaitContext>
        </MemoryRouter>
      </I18nextProvider>,
    );
    const label = i18n.t('quiz-player:player.texture.loadingScene');
    expect(await screen.findByRole('button', { name: `wait: ${label}` })).toBeDefined();
    expect(screen.getByRole('radio')).toBeDefined();
  });
});
