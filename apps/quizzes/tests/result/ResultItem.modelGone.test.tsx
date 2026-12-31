// @vitest-environment jsdom
// #777: the result of a question about areas whose model is not there any more. The files of a model that was
// unpublished or deleted (also after its quiz was deleted) answer 404 / 410, which the viewer reports as
// `onUnavailable`; a load that only failed is not reported there and stays the viewer's, with its own retry.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import type { QuizResultItem } from '@mish/api-client/assessment';
import { AttemptColumns } from '../../src/player/AttemptColumns';
import { ResultItem } from '../../src/result/ResultItem';

vi.mock('@mish/auth', () => ({ getAccessToken: async () => null }));
vi.mock('@mish/learning', () => ({ useLearningCollector: () => null }));
const viewer = vi.hoisted(() => ({
  props: null as null | { onUnavailable?: (id: string) => void; onError?: (error: Error) => void },
}));
vi.mock('@mish/3d-viewer', () => ({
  fromQuizModel: (model: { modelId: string }) => ({ model: { id: model.modelId }, areas: [], name: null }),
  // "retry" goes away when pressed, as the viewer's button of a failed load does.
  ModelViewer: function Viewer(props: NonNullable<typeof viewer.props>) {
    viewer.props = props;
    const [retried, setRetried] = useState(false);
    return (
      <>
        <button type="button">scene tool</button>
        {retried ? null : (
          <button type="button" onClick={() => setRetried(true)}>
            retry
          </button>
        )}
      </>
    );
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
    answerAreaName: 'collum femoris',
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
const region = () => document.querySelector('p[role="status"][aria-live]')!;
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
  it('#983: the page is laid out as for any other question once the model is known to be gone', async () => {
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <AttemptColumns bar="bar" messages={null} foot="foot" model="q" quizModel>
          <ResultItem item={item()} number={1} total={2} />
        </AttemptColumns>
      </I18nextProvider>,
    );
    await screen.findByRole('button', { name: 'scene tool' });
    // While the model is there or on its way, the layout of a question on a model.
    expect(container.querySelector('[data-model]')).not.toBeNull();
    await gone();
    expect(container.querySelector('[data-model]')).toBeNull();
  });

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
        expect(answers()).toEqual([`${letter} A: collum femoris`, `${letter} C: caput femoris`]);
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

  it('a model that only failed to load (the viewer reports an error) keeps its scene and hint', async () => {
    render(view(item()));
    await screen.findByRole('button', { name: 'scene tool' });
    act(() => viewer.props!.onError?.(new Error('download failed: 500')));
    expect(screen.getByRole('region', { name: t('result.scene') })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'scene tool' })).toBeTruthy();
    expect(screen.getByText(t('result.sceneHint'))).toBeTruthy();
    expect(screen.queryByText(t('result.modelGoneTitle'))).toBeNull();
  });

  it('is said by a polite region that was there before, empty', async () => {
    render(view(item()));
    const before = region();
    expect(before.getAttribute('aria-live')).toBe('polite');
    expect(before.textContent).toBe('');
    await gone();
    expect(region()).toBe(before);
    expect(before.textContent).toBe(`${t('result.modelGoneTitle')}. ${t('result.modelGoneBody')}`);
    // Said once: the visible message is no live region of its own.
    expect(screen.getByText(t('result.modelGoneTitle')).closest('[aria-live]')!.getAttribute('aria-live')).toBe('off');
    expect(document.activeElement).toBe(document.body);
  });

  it('the focus that was in the scene goes to the message, which is then not announced too', async () => {
    render(view(item()));
    (await screen.findByRole('button', { name: 'scene tool' })).focus();
    await gone();
    act(() => viewer.props!.onUnavailable!('m'));
    // The body has the text too, but not the attribute.
    expect(document.activeElement!.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement!.textContent).toContain(t('result.modelGoneTitle'));
    expect(region().textContent).toBe('');
  });

  it('every return to the question asks for its model again', async () => {
    const shown = render(view(item()));
    await gone();
    shown.rerender(view(item('f1', { questionId: 'other' })));
    expect(await screen.findByRole('button', { name: 'scene tool' })).toBeTruthy();
    shown.rerender(view(item()));
    expect(await screen.findByRole('button', { name: 'scene tool' })).toBeTruthy();
  });

  it('the focus that fell from "try again" of a failed load still goes to the message', async () => {
    render(view(item()));
    const retry = await screen.findByRole('button', { name: 'retry' });
    retry.focus();
    fireEvent.click(retry);
    expect(document.activeElement).toBe(document.body);
    await gone();
    // The body has the text too, but not the attribute.
    expect(document.activeElement!.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement!.textContent).toContain(t('result.modelGoneTitle'));
    expect(region().textContent).toBe('');
  });

  it('a focus that left the scene before is not taken back', async () => {
    render(view(item()));
    (await screen.findByRole('button', { name: 'scene tool' })).focus();
    const outside = document.body.appendChild(document.createElement('button'));
    outside.focus();
    outside.blur();
    await gone();
    expect(document.activeElement).toBe(document.body);
    outside.remove();
  });

  it('nor after a press elsewhere on the page', async () => {
    render(view(item()));
    const tool = await screen.findByRole('button', { name: 'scene tool' });
    tool.focus();
    tool.blur();
    fireEvent.pointerDown(document.body);
    await gone();
    expect(document.activeElement).toBe(document.body);
  });
});
