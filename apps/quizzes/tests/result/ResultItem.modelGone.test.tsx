// @vitest-environment jsdom
// #777: the result of a question about areas whose model is not there any more. The files of a model that was
// unpublished or deleted (also after its quiz was deleted) answer 404 / 410, which the viewer reports as
// `onUnavailable`; a load that only failed is not reported there and stays the viewer's, with its own retry.
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import type { QuizResultItem } from '@mish/api-client/assessment';
import { ResultItem } from '../../src/result/ResultItem';

vi.mock('@mish/auth', () => ({ getAccessToken: async () => null }));
vi.mock('@mish/learning', () => ({ useLearningCollector: () => null }));
const viewer = vi.hoisted(() => ({ props: null as null | { onUnavailable?: (id: string) => void } }));
vi.mock('@mish/3d-viewer', () => ({
  fromQuizModel: (model: { modelId: string }) => ({ model: { id: model.modelId }, areas: [], name: null }),
  ModelViewer: (props: { onUnavailable?: (id: string) => void }) => {
    viewer.props = props;
    return <button type="button">scene tool</button>;
  },
}));
await import('../../src/player/TextureScene');

const item = (fileId = 'f1', over: Partial<QuizResultItem> = {}) =>
  ({
    questionId: `q-${fileId}`,
    outcome: 'incorrect',
    points: 0,
    maxPoints: 1,
    answer: { type: 'TEXTURE_CLICK', letter: 'A' },
    correctAnswer: { type: 'TEXTURE_CLICK', letter: 'C', areaName: 'caput femoris' },
    question: {
      type: 'TEXTURE_CLICK',
      questionId: `q-${fileId}`,
      questionText: 'Kde?',
      textureId: 't',
      model: { modelId: `m-${fileId}`, version: 1, fileId, textures: [] },
      letters: [],
    },
    ...over,
  }) as QuizResultItem;

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-player:${key}`, options);
const view = (shown: QuizResultItem) => (
  <I18nextProvider i18n={i18n}>
    <ResultItem item={shown} number={1} total={2} />
  </I18nextProvider>
);
const gone = async () => {
  await screen.findByRole('button', { name: 'scene tool' });
  act(() => viewer.props!.onUnavailable!('m'));
};
const answers = () => [...document.querySelectorAll('dd')].map((e) => e.textContent);

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['quiz-player'] });
});
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ getExtension: () => null } as never);
  viewer.props = null;
});
afterEach(cleanup);

describe('a result about a model that is gone (#777)', () => {
  for (const lng of ['cs', 'en'] as const) {
    it(`${lng}: the message and the answers in words; no scene, no tool of it, no hint about the model`, async () => {
      await i18n.changeLanguage(lng);
      try {
        render(view(item()));
        await gone();
        expect(screen.getByText(t('result.modelGoneTitle'))).toBeTruthy();
        expect(screen.getByText(t('result.modelGoneBody'))).toBeTruthy();
        expect(screen.queryByRole('region')).toBeNull();
        expect(screen.queryByRole('button', { name: 'scene tool' })).toBeNull();
        expect(screen.queryByText(t('result.sceneHint'))).toBeNull();
        const letter = lng === 'cs' ? 'Oblast' : 'Area';
        expect(answers()).toEqual([`${letter} A`, `${letter} C: caput femoris`]);
      } finally {
        await i18n.changeLanguage('cs');
      }
    });
  }

  it('unanswered and with hidden answers: still the message, without the hint of the unanswered question', async () => {
    render(view(item('f1', { answer: null, outcome: 'unanswered', correctAnswer: undefined })));
    await gone();
    expect(screen.getByText(t('result.modelGoneTitle'))).toBeTruthy();
    expect(screen.queryByText(t('result.sceneHintUnanswered'))).toBeNull();
    expect(answers()).toEqual([t('result.noAnswer')]);
  });

  it('the next question with another model shows its scene', async () => {
    const shown = render(view(item()));
    await gone();
    shown.rerender(view(item('f2')));
    const region = await screen.findByRole('region', { name: t('result.scene') });
    expect(within(region).getByRole('button', { name: 'scene tool' })).toBeTruthy();
    expect(screen.queryByText(t('result.modelGoneTitle'))).toBeNull();
  });

  it('a model the viewer does not call unavailable (it only failed to load) keeps its scene and hint', async () => {
    render(view(item()));
    await screen.findByRole('button', { name: 'scene tool' });
    expect(screen.getByRole('region', { name: t('result.scene') })).toBeTruthy();
    expect(screen.getByText(t('result.sceneHint'))).toBeTruthy();
    expect(screen.queryByText(t('result.modelGoneTitle'))).toBeNull();
  });
});
