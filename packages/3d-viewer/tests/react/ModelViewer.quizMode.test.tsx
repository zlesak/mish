import { act, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AreaPick } from '../../src/scene/types';
import type { ViewerController } from '../../src/scene/ViewerController';
import { renderWithI18n } from '../i18n';
import { ModelViewer, type ModelViewerHandle, type ModelViewerProps } from '../../src/react/ModelViewer';
import type { QuizArea, ViewerArea } from '../../src/react/areas';

// #546: the quiz mode is a type. What the types refuse, a quiz still does not show when it arrives all the same.

type Callbacks = Required<NonNullable<ConstructorParameters<typeof ViewerController>[0]>>;
const scene = vi.hoisted(() => ({ callbacks: null as unknown }));
const callbacks = () => scene.callbacks as Callbacks;

vi.mock('../../src/scene/ViewerController', () => ({
  ViewerController: class {
    constructor(callbacks: unknown) {
      scene.callbacks = callbacks;
    }
    init() {
      return Promise.resolve();
    }
    getCameraActions() {
      return null;
    }
    sync() {}
    setMaskOpacity() {}
    setPartsTextureMode() {}
    retryHighlight() {
      return false;
    }
    focusSelectedArea() {
      return Promise.resolve(true);
    }
    dispose() {}
  },
}));

beforeEach(() => {
  scene.callbacks = null;
  window.localStorage.clear();
});

/** Areas with everything a CSV could name them by, as an object wider than `QuizArea` would carry it. */
const smuggled = [
  {
    textureId: 'mask',
    color: '#ff0000',
    letter: 'A',
    quizArea: true,
    label: 'KANAREK-1',
    textureName: 'KANAREK-TEXTURA-1',
  },
  {
    textureId: 'mask',
    color: '#00ff00',
    letter: 'B',
    quizArea: true,
    label: 'KANAREK-2',
    textureName: 'KANAREK-TEXTURA-2',
  },
] as unknown as QuizArea[];

/** Every prop the quiz mode refuses, arriving all the same (a spread, a host built without these types). */
const refused = {
  areaLabels: 'names',
  areaList: 'shown',
  highlightOn: 'main',
  areaCallouts: true,
  textures: [
    { id: null, label: 'Povrch' },
    { id: 'mask', label: 'KANAREK-VOLBA' },
  ],
  onTextureChange: () => undefined,
  modelName: 'KANAREK-MODEL',
  orientation: { front: '+z', up: '+y' },
  poster: { src: 'poster.png', alt: 'KANAREK-OBRAZEK' },
};

function quiz(extra: object = {}) {
  const passed = {
    ...refused,
    mode: 'quiz',
    models: [{ id: 'femur', url: '/m.glb', mainTextureUrl: '/mask.png', textures: [{ id: 'mask', url: '/mask.png' }] }],
    activeModelId: 'femur',
    activeTextureId: 'mask',
    areas: smuggled,
    detectWebGL2: () => true,
    ...extra,
  } as unknown as ModelViewerProps;
  return <ModelViewer {...passed} />;
}

/** The text and every attribute of the page. */
const page = () => document.body.innerHTML;

const noName = () => {
  expect(page()).not.toContain('KANAREK');
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.queryByRole('listbox')).toBeNull();
  // Nor the button of the panel, whose name and title would say what is chosen (MOD-040).
  expect(document.querySelector('[data-panel-toggle]')).toBeNull();
  expect(screen.queryByRole('button', { name: /popisk/i })).toBeNull();
  expect(page()).not.toMatch(/anterior|posterior|superior|inferior/i);
};

const rowText = () => document.querySelector('[data-selection-row] [role="status"]')?.textContent;

const pick = (color: string): AreaPick => ({ modelId: 'femur', textureId: 'mask', color, questionId: null });

describe('the quiz mode renders no area name', () => {
  it('in 3D: with the areas texture loaded, after a click, a highlight from the host and a highlight that failed', async () => {
    window.localStorage.setItem('mish.viewer.callouts', '1');
    const onAreaSelect = vi.fn();
    const ref = createRef<ModelViewerHandle>();
    await renderWithI18n(quiz({ onAreaSelect, ref, correctArea: { textureId: 'mask', color: '#00ff00' } }));
    await waitFor(() => expect(scene.callbacks).not.toBeNull());
    act(() => {
      callbacks().onTextureLoaded('/mask.png');
      callbacks().onModelRendered('femur');
    });
    noName();
    expect(screen.getByRole('application').getAttribute('aria-label')).toBe('Interaktivní 3D scéna');

    act(() => callbacks().onAreaPicked(pick('#ff0000')));
    expect(rowText()).toBe('Vybraná oblast: A');
    expect(onAreaSelect).toHaveBeenLastCalledWith(
      { textureId: 'mask', color: '#ff0000', letter: 'A', quizArea: true },
      pick('#ff0000'),
    );
    noName();

    act(() => void ref.current!.highlightArea('femur', 'mask', '#00ff00'));
    expect(rowText()).toBe('Vybraná oblast: B');
    expect(onAreaSelect.mock.lastCall![0]).toEqual({
      textureId: 'mask',
      color: '#00ff00',
      letter: 'B',
      quizArea: true,
    });
    noName();

    act(() => callbacks().onError(new Error('mask'), { modelId: 'femur', highlight: 'mask:#00ff00:mask:#00ff00' }));
    noName();
  });

  it('without WebGL 2: with a selection and the correct area', async () => {
    const ref = createRef<ModelViewerHandle>();
    const onAreaSelect = vi.fn();
    await renderWithI18n(
      quiz({
        detectWebGL2: () => false,
        highlightedArea: smuggled[0],
        correctArea: { textureId: 'mask', color: '#00ff00' },
        ref,
        onAreaSelect,
      }),
    );
    expect(rowText()).toBe('Vybraná oblast: A');
    expect(screen.getByText('3D scénu nelze zobrazit')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByTestId('correct-area').textContent).toBe('Správná oblast: B');
    noName();
    act(() => void ref.current!.highlightArea('femur', 'mask', '#00ff00'));
    expect(onAreaSelect).toHaveBeenLastCalledWith({ textureId: 'mask', color: '#00ff00', letter: 'B', quizArea: true });
    noName();
  });

  it('the explore mode with the same areas names them', async () => {
    await renderWithI18n(quiz({ mode: 'explore', detectWebGL2: () => false }));
    expect(page()).toContain('KANAREK-1');
  });
});

/** Never called: `tsc` fails when one of these compiles (the unused `@ts-expect-error`). */
export function wrongCombinations(named: ViewerArea[], areas: QuizArea[]) {
  const common = { models: [], activeModelId: null } as const;
  return [
    // @ts-expect-error a quiz that forgets its mode
    <ModelViewer key="0" {...common} areas={areas} />,
    // @ts-expect-error nor with the selection alone
    <ModelViewer key="0b" {...common} highlightedArea={areas[0]!} />,
    // @ts-expect-error no name of the model
    <ModelViewer key="0c" {...common} mode="quiz" modelName="Femur" />,
    // @ts-expect-error no anatomical directions
    <ModelViewer key="0d" {...common} mode="quiz" orientation={{ front: '+z', up: '+y' }} />,
    // @ts-expect-error no poster
    <ModelViewer key="0e" {...common} mode="quiz" poster={{ src: 'a.png', alt: 'a' }} />,
    // @ts-expect-error a quiz takes no area with a name
    <ModelViewer key="1" {...common} mode="quiz" areas={named} />,
    <ModelViewer
      key="2"
      {...common}
      mode="quiz"
      // @ts-expect-error not even one
      areas={[{ textureId: 't', color: '#000', letter: 'A', quizArea: true, label: 'x' }]}
    />,
    // @ts-expect-error nor a selection with a name
    <ModelViewer key="3" {...common} mode="quiz" highlightedArea={named[0]!} />,
    // @ts-expect-error no callouts
    <ModelViewer key="4" {...common} mode="quiz" areaCallouts />,
    // @ts-expect-error no list of areas
    <ModelViewer key="5" {...common} mode="quiz" areaList="shown" />,
    // @ts-expect-error the highlight follows from the mode
    <ModelViewer key="6" {...common} mode="quiz" highlightOn="main" />,
    // @ts-expect-error no switch of textures
    <ModelViewer key="7" {...common} mode="quiz" textures={[]} />,
    // @ts-expect-error nor its callback
    <ModelViewer key="8" {...common} mode="quiz" onTextureChange={() => undefined} />,
    // @ts-expect-error nor through a spread
    <ModelViewer key="9" {...common} mode="quiz" {...{ areaCallouts: true }} />,
    // @ts-expect-error how areas are named is no prop
    <ModelViewer key="10" {...common} areaLabels="letters" />,
    <ModelViewer key="11" {...common} mode="quiz" areas={areas} highlightedArea={areas[0]!} />,
    <ModelViewer key="12" {...common} areas={named} areaList="hidden" highlightOn="shown" />,
  ];
}
