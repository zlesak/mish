// @vitest-environment jsdom
// #724: the result of a question about areas where the model cannot be drawn (no WebGL 2): nothing explains it.
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { ResultItem } from '../../src/result/ResultItem';

vi.mock('../../src/player/TextureScene', () => ({ default: () => <p>scene</p> }));

describe('a question about areas in a result without WebGL 2 (#724)', () => {
  it('does not explain what the model would show', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const i18n = await createI18n({ namespaces: ['quiz-player'] });
    const item = {
      questionId: 'q',
      outcome: 'incorrect',
      points: 0,
      answer: { type: 'TEXTURE_CLICK', letter: 'A' },
      question: { type: 'TEXTURE_CLICK', text: 'Kde?', points: 1, textureId: 't', model: {}, letters: [] },
    } as never;
    render(
      <I18nextProvider i18n={i18n}>
        <ResultItem item={item} number={1} total={1} />
      </I18nextProvider>,
    );
    expect(await screen.findByText('scene')).toBeTruthy();
    expect(screen.queryByText(i18n.t('quiz-player:result.sceneHint'))).toBeNull();
  });
});
