// @vitest-environment jsdom
// #720: a question about areas where the model cannot be drawn (no WebGL 2). The viewer is a stand-in that says so.
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { AppLocaleProvider } from '@mish/ui/locale';

vi.mock('@mish/learning', () => ({ useLearningCollector: () => null }));
const viewer = vi.hoisted(() => ({ loaded: false }));
vi.mock('@mish/3d-viewer', () => {
  viewer.loaded = true;
  return { fromQuizModel: () => null, ModelViewer: () => null };
});

const { QuestionInput } = await import('../../src/player/questions');
const { SceneStageContext } = await import('../../src/player/sceneStage');
const { AttemptColumns } = await import('../../src/player/AttemptColumns');

const question = {
  questionId: 'q',
  type: 'TEXTURE_CLICK',
  text: 'Kde?',
  points: 1,
  textureId: 't',
  model: { modelId: 'm', version: 1, fileId: 'f', textures: [] },
  letters: [{ letter: 'A', color: '#ff0000' }],
} as never;
const nothing = () => undefined;

async function show(answer?: { type: 'TEXTURE_CLICK'; letter: string }) {
  const i18n = await createI18n({ namespaces: ['quiz-player'] });
  const onChange = vi.fn();
  render(
    <I18nextProvider i18n={i18n}>
      <AppLocaleProvider>
        <MemoryRouter>
          <QuestionInput question={question} answer={answer} onChange={onChange} onDraft={nothing} onFlush={nothing} />
        </MemoryRouter>
      </AppLocaleProvider>
    </I18nextProvider>,
  );
  // At once: no letter can be pressed while the viewer's chunk is still on its way.
  expect(screen.queryAllByRole('radio')).toEqual([]);
  expect(screen.getByText('Na tuto otázku v tomto prohlížeči nejde odpovědět')).toBeTruthy();
  expect(viewer.loaded).toBe(false);
  return onChange;
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(cleanup);

describe('a question about areas without WebGL 2 (#720)', () => {
  it('says so and what to do, and offers no letters', async () => {
    const onChange = await show();
    expect(screen.getByText(/Otevřete kvíz v jiném prohlížeči nebo na jiném zařízení/)).toBeTruthy();
    expect(screen.queryAllByRole('radio')).toEqual([]);
    expect(screen.queryByText(/Klikněte do modelu/)).toBeNull();
    expect(screen.queryByText(/dřívější odpověď/)).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('an answer given elsewhere can be seen and is left as it is', async () => {
    const onChange = await show({ type: 'TEXTURE_CLICK', letter: 'B' });
    expect(screen.getByText('Vaše dřívější odpověď: oblast B.')).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('a probe that throws is a browser that cannot draw', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      throw new Error('blocked');
    });
    await show();
  });

  it('#613: leaves the page’s stage beside the question empty, so it takes no room', async () => {
    const i18n = await createI18n({ namespaces: ['quiz-player'] });
    const stage = document.body.appendChild(document.createElement('div'));
    render(
      <I18nextProvider i18n={i18n}>
        <AppLocaleProvider>
          <MemoryRouter>
            <SceneStageContext value={{ stage, wide: true }}>
              <QuestionInput
                question={question}
                answer={undefined}
                onChange={nothing}
                onDraft={nothing}
                onFlush={nothing}
              />
            </SceneStageContext>
          </MemoryRouter>
        </AppLocaleProvider>
      </I18nextProvider>,
    );
    expect(stage.childElementCount).toBe(0);
    stage.remove();
  });

  it('#983: the page is laid out as for any other question', async () => {
    const i18n = await createI18n({ namespaces: ['quiz-player'] });
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <AppLocaleProvider>
          <MemoryRouter>
            <AttemptColumns bar="bar" messages={null} foot="foot" model="q" quizModel>
              <QuestionInput
                question={question}
                answer={undefined}
                onChange={nothing}
                onDraft={nothing}
                onFlush={nothing}
              />
            </AttemptColumns>
          </MemoryRouter>
        </AppLocaleProvider>
      </I18nextProvider>,
    );
    expect(container.querySelector('[data-model]')).toBeNull();
  });
});
