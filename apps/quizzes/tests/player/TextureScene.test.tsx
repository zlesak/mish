// @vitest-environment jsdom
// The quiz model's T2 pick (AN-7, R81): only a click on the model while answering, with the quiz; never a result.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AttemptModel } from '@mish/api-client/assessment';

const learning = vi.hoisted(() => ({
  collector: null as null | { push: (e: unknown) => void },
  pushed: [] as unknown[],
}));
const viewer = vi.hoisted(() => ({ props: {} as Record<string, unknown> }));
vi.mock('@mish/learning', () => ({ useLearningCollector: () => learning.collector }));
// The viewer as a stand-in: a "click on the model" (area + pick with UV), a "choice without a pick", a "miss".
vi.mock('@mish/3d-viewer', () => ({
  fromQuizModel: (
    model: { modelId: string },
    q: { textureId: string; letters: { letter: string; color: string }[] },
  ) => ({
    model: { id: model.modelId, url: 'x', textures: [{ id: q.textureId, url: 'y' }] },
    areas: q.letters.map((l) => ({ textureId: q.textureId, color: l.color, label: l.letter, letter: l.letter })),
    name: null,
  }),
  ModelViewer: (props: {
    areas: { letter: string; textureId: string }[];
    onAreaSelect: (a: unknown, p?: unknown) => void;
  }) => {
    viewer.props = props;
    const [a] = props.areas;
    return (
      <>
        <button
          onClick={() =>
            props.onAreaSelect(a, {
              modelId: 'm1',
              textureId: a!.textureId,
              color: '#00ff00',
              questionId: null,
              uv: [0.25, 0.5],
            })
          }
        >
          click
        </button>
        <button onClick={() => props.onAreaSelect(a)}>no-pick</button>
        <button
          onClick={() =>
            props.onAreaSelect(null, {
              modelId: 'm1',
              textureId: null,
              color: '#000000',
              questionId: null,
              uv: [0.1, 0.1],
            })
          }
        >
          miss
        </button>
      </>
    );
  },
}));

const { default: TextureScene } = await import('../../src/player/TextureScene');

const model: AttemptModel = {
  modelId: 'm1',
  version: 2,
  fileId: 'f-model',
  textures: [{ textureId: 't-oblasti', textureFileId: 'f-oblasti', isPrimary: false }],
};
const letters = [{ letter: 'A', color: '#00ff00' }];
const clickAll = () =>
  ['click', 'no-pick', 'miss'].forEach((name) => fireEvent.click(screen.getByRole('button', { name })));

beforeEach(() => {
  learning.pushed = [];
  learning.collector = { push: (e) => void learning.pushed.push(e) };
});
afterEach(cleanup);

describe('TextureScene – T2 area-select in a quiz (AN-7, R81)', () => {
  it('while answering: only the click on the model with its UV, the quiz and the model', () => {
    const onSelectLetter = vi.fn();
    render(
      <TextureScene
        model={model}
        textureId="t-oblasti"
        letters={letters}
        selectedLetter={null}
        onSelectLetter={onSelectLetter}
        quizId="quiz1"
      />,
    );
    clickAll();
    expect(onSelectLetter).toHaveBeenCalledWith('A');
    expect(learning.pushed).toEqual([
      { kind: 'area-select', modelId: 'm1', textureId: 't-oblasti', uv: [0.25, 0.5], context: 'quiz', quizId: 'quiz1' },
    ]);
  });

  it('a result (read-only, no onSelectLetter), a page without the quiz, or no collector: nothing', () => {
    render(<TextureScene model={model} textureId="t-oblasti" letters={letters} selectedLetter="A" quizId="quiz1" />);
    clickAll();
    cleanup();
    render(
      <TextureScene
        model={model}
        textureId="t-oblasti"
        letters={letters}
        selectedLetter={null}
        onSelectLetter={() => undefined}
      />,
    );
    clickAll();
    cleanup();
    learning.collector = null;
    render(
      <TextureScene
        model={model}
        textureId="t-oblasti"
        letters={letters}
        selectedLetter={null}
        onSelectLetter={() => undefined}
        quizId="quiz1"
      />,
    );
    clickAll();
    expect(learning.pushed).toEqual([]);
  });
});

describe('TextureScene – where the correct area is', () => {
  const two = [...letters, { letter: 'B', color: '#ff0000' }];

  it('a running attempt gives the viewer nothing about it: no correct area, the areas in the server’s order', () => {
    for (const selected of [null, 'B']) {
      render(
        <TextureScene
          model={model}
          textureId="t-oblasti"
          letters={two}
          selectedLetter={selected}
          onSelectLetter={() => undefined}
          quizId="quiz1"
        />,
      );
      expect(viewer.props).not.toHaveProperty('correctArea');
      expect((viewer.props.areas as { letter: string }[]).map((a) => a.letter)).toEqual(['A', 'B']);
      // The camera turns only to what is highlighted: the student's own choice.
      expect((viewer.props.highlightedArea as { letter: string } | null)?.letter ?? null).toBe(selected);
      cleanup();
    }
  });

  it('a result hands it over, so the viewer opens with it in view', () => {
    render(<TextureScene model={model} textureId="t-oblasti" letters={two} selectedLetter="A" correctLetter="B" />);
    expect(viewer.props.correctArea).toEqual({ textureId: 't-oblasti', color: '#ff0000' });
  });
});
