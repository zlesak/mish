// @vitest-environment jsdom
// #613: the question on a model beside its scene. The scene stands in the page's stage, outside the question's fieldset,
// and stays for the next question on the same model; a late click in it never answers that next question.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import type { TextureClickAttemptQuestion } from '@mish/api-client/assessment';
import { TextureInput } from '../../src/player/questions';
import { SceneStageContext } from '../../src/player/sceneStage';

const viewer = vi.hoisted(() => ({
  mounts: 0,
  props: null as null | { onAreaSelect?: (area: { letter: string } | null) => void },
}));
vi.mock('@mish/auth', () => ({ getAccessToken: async () => null }));
vi.mock('@mish/learning', () => ({ useLearningCollector: () => null }));
vi.mock('@mish/3d-viewer', async () => {
  const { useEffect, useState: state } = await import('react');
  return {
    fromQuizModel: (model: { modelId: string }) => ({ model: { id: model.modelId }, areas: [], name: null }),
    ModelViewer: function Viewer(props: NonNullable<typeof viewer.props>) {
      viewer.props = props;
      useEffect(() => {
        viewer.mounts += 1;
      }, []);
      const [phase, setPhase] = state('idle');
      return (
        <div data-viewer-state={phase}>
          <button type="button" onClick={() => setPhase('error')}>
            fail
          </button>
          <button type="button" onClick={() => setPhase('loading')}>
            retry
          </button>
          <button type="button" onClick={() => setPhase('idle')}>
            drawn
          </button>
        </div>
      );
    },
  };
});
await import('../../src/player/TextureScene');

const question = (n: number) =>
  ({
    type: 'TEXTURE_CLICK',
    questionId: `q${n}`,
    textureId: 't',
    model: { modelId: 'm', version: 1, fileId: 'f', textures: [] },
    letters: [
      { letter: 'A', color: '#00ff00' },
      { letter: 'B', color: '#0000ff' },
    ],
  }) as unknown as TextureClickAttemptQuestion;

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-player:${key}`, options);
const onChange = vi.fn();

interface PageProps {
  n: number;
  letter?: string;
  disabled?: boolean;
  /** From 64rem the model stands beside the question, narrower inside it. */
  wide?: boolean;
}
function Page({ n, letter, disabled, wide = true }: PageProps) {
  const [stage, setStage] = useState<HTMLElement | null>(null);
  return (
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <SceneStageContext value={{ stage, wide }}>
          <fieldset disabled={disabled}>
            <TextureInput
              question={question(n)}
              answer={letter ? { type: 'TEXTURE_CLICK', letter } : undefined}
              onChange={onChange}
              onDraft={vi.fn()}
              onFlush={vi.fn()}
            />
          </fieldset>
          <div data-testid="stage" ref={setStage} />
        </SceneStageContext>
      </MemoryRouter>
    </I18nextProvider>
  );
}
const drawn = () => screen.findByRole('button', { name: 'fail' });
const scene = () => screen.getByRole('region', { name: t('player.texture.scene') });
const press = () => fireEvent.pointerDown(scene());
const pick = (letter: string) => act(() => viewer.props!.onAreaSelect!({ letter }));
const radios = () => screen.queryAllByRole('radio');

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['quiz-player'] });
});
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ getExtension: () => null } as never);
  viewer.mounts = 0;
});
afterEach(() => {
  cleanup();
  onChange.mockClear();
});

describe('a question on a model in the layout with a stage (#613)', () => {
  it('puts the scene into the stage, outside the fieldset, and keeps it for the next question of the model', async () => {
    const shown = render(<Page n={1} />);
    await drawn();
    expect(screen.getByTestId('stage').contains(scene())).toBe(true);
    expect(scene().closest('fieldset')).toBeNull();
    shown.rerender(<Page n={2} />);
    await drawn();
    expect(viewer.mounts).toBe(1);
  });

  it('a press in the scene answers the question it began on only', async () => {
    const shown = render(<Page n={1} />);
    await drawn();
    press();
    pick('A');
    expect(onChange).toHaveBeenLastCalledWith({ type: 'TEXTURE_CLICK', letter: 'A' });
    onChange.mockClear();
    press();
    shown.rerender(<Page n={2} />);
    pick('B');
    expect(onChange).not.toHaveBeenCalled();
    press();
    pick('B');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('takes no press while the quiz is being handed in', async () => {
    render(<Page n={1} disabled />);
    await drawn();
    press();
    pick('A');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('each letter has a sample of its colour, and the radio is named by the letter only', async () => {
    render(<Page n={1} />);
    await drawn();
    expect(radios().map((r) => r.getAttribute('aria-label'))).toEqual(
      ['A', 'B'].map((letter) => t('player.texture.letter', { letter })),
    );
    const sample = radios()[0]!.parentElement!.querySelector<HTMLElement>('[style]')!;
    expect(sample.style.backgroundColor).toBe('rgb(0, 255, 0)');
    expect(sample.getAttribute('aria-hidden')).toBe('true');
    expect(sample.textContent).toBe('');
  });

  it('a model that failed to load keeps the scene with its retry; the hint and the letters go until it is drawn', async () => {
    render(<Page n={1} letter="A" />);
    await drawn();
    fireEvent.click(screen.getByRole('button', { name: 'fail' }));
    await vi.waitFor(() => expect(radios()).toHaveLength(0));
    expect(screen.queryByText(t('player.texture.hint'))).toBeNull();
    expect(screen.queryByText(t('player.texture.lettersHint'))).toBeNull();
    expect(screen.getByText(t('player.texture.answered', { letter: 'A' }))).toBeTruthy();
    expect(screen.getByRole('button', { name: 'retry' })).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'retry' })));
    expect(radios()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'drawn' }));
    await vi.waitFor(() => expect(radios()).toHaveLength(2));
    expect(screen.getByText(t('player.texture.hint'))).toBeTruthy();
  });

  it('narrow: the model stands under the question and what is picked, above the letters; widening keeps it', async () => {
    const shown = render(<Page n={1} letter="A" wide={false} />);
    await drawn();
    const picked = screen.getByText(t('player.texture.selected', { letter: 'A' }));
    const before = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(scene().closest('fieldset')).toBeTruthy();
    expect(before(picked, scene())).toBe(true);
    expect(before(scene(), screen.getByText(t('player.texture.hint')))).toBe(true);
    expect(before(scene(), radios()[0]!)).toBe(true);
    shown.rerender(<Page n={1} letter="A" wide />);
    expect(screen.getByTestId('stage').contains(scene())).toBe(true);
    expect(screen.getAllByText(t('player.texture.selected', { letter: 'A' }))).toHaveLength(1);
    expect(viewer.mounts).toBe(1);
  });
});
