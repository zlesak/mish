import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { startTransition, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AreaPick, SceneCallbacks } from '../../src/scene/types';
import type { ViewerController, ViewerSelection } from '../../src/scene/ViewerController';
import { areaCombobox, chooseArea, chosenOption, offeredAreaNames } from '../areas';
import { renderWithI18n } from '../i18n';
import type { ViewerArea } from '../../src/react/areas';
import { ModelViewer, type ExploreViewerProps } from '../../src/react/ModelViewer';

// #242 (a drag or a click elsewhere must not drop the selected area) and #243 (only the areas of the shown texture are
// offered). The scene is replaced by a fake controller: these are rules of the React layer, the click-vs-drag
// threshold itself is tested in EventManager.test.ts.

const scene = vi.hoisted(() => ({
  callbacks: null as null | (SceneCallbacks & { onAreaPicked?: (pick: AreaPick) => void }),
  syncs: [] as ViewerSelection[],
  focusCalls: 0,
  correctCalls: 0,
  retries: [] as string[],
  retry: false,
}));

vi.mock('../../src/scene/ViewerController', () => ({
  ViewerController: class {
    constructor(callbacks: SceneCallbacks) {
      scene.callbacks = callbacks;
    }
    init() {
      return Promise.resolve();
    }
    getCameraActions() {
      return null;
    }
    sync(_models: unknown, selection: ViewerSelection) {
      scene.syncs.push(selection);
    }
    setMaskOpacity() {}
    retryHighlight(textureId: string, color: string) {
      scene.retries.push(`${textureId}:${color}`);
      return scene.retry;
    }
    setBackground() {
      return Promise.resolve();
    }
    restoreDefaultBackground() {
      return Promise.resolve();
    }
    cancelLoading() {}
    focusCorrectArea() {
      scene.correctCalls++;
      return Promise.resolve(true);
    }
    focusSelectedArea() {
      scene.focusCalls++;
      return Promise.resolve(true);
    }
    dispose() {}
  },
}));

beforeEach(() => {
  scene.callbacks = null;
  scene.syncs = [];
  scene.focusCalls = 0;
  scene.correctCalls = 0;
  scene.retries = [];
  scene.retry = false;
});

/** femur.1001 (main, no areas), femur.1001-parts1 and -parts2 with their own areas – the user's model in #243. */
const areas: ViewerArea[] = [
  { textureId: 'parts1', color: '#ff0000', label: 'Hlavice' },
  { textureId: 'parts1', color: '#00ff00', label: 'Krček' },
  { textureId: 'parts2', color: '#ff0000', label: 'Diafýza' },
  { textureId: 'parts2', color: '#0000ff', label: 'Epifýza' },
];
const femur = { id: 'femur', url: '/api/models/femur/files/f1', mainTextureUrl: '/main.png' };

const pick = (color: string, textureId: string | null = 'parts1'): AreaPick => ({
  modelId: 'femur',
  textureId,
  color,
  questionId: null,
});

async function viewer(props: Partial<ExploreViewerProps> = {}) {
  const result = await renderWithI18n(
    <ModelViewer
      models={[femur]}
      activeModelId="femur"
      activeTextureId="parts1"
      areas={areas}
      orientation={{ front: '+z', up: '+y' }}
      detectWebGL2={() => true}
      {...props}
    />,
  );
  await waitFor(() => expect(scene.callbacks).not.toBeNull());
  return result;
}

const lastHighlight = () => scene.syncs.at(-1)?.highlight ?? null;

describe('#242 selection vs. clicks on the scene', () => {
  it('a click on a colour that is no area (or a gap between areas) keeps the selected area', async () => {
    const user = userEvent.setup();
    const onAreaSelect = vi.fn();
    await viewer({ onAreaSelect });
    await chooseArea(user, 'Hlavice');
    onAreaSelect.mockClear();

    act(() => scene.callbacks!.onAreaPicked!(pick('#123456')));

    expect(onAreaSelect).not.toHaveBeenCalled();
    expect(lastHighlight()).toEqual({ textureId: 'parts1', color: '#ff0000' });
    expect(screen.getByText('Vybraná oblast: Hlavice')).toBeTruthy();
  });

  it('a real click on another area changes the selection and reports the pick', async () => {
    const user = userEvent.setup();
    const onAreaSelect = vi.fn();
    await viewer({ onAreaSelect });
    await chooseArea(user, 'Hlavice');

    act(() => scene.callbacks!.onAreaPicked!(pick('#00ff00')));

    expect(onAreaSelect).toHaveBeenLastCalledWith(areas[1], pick('#00ff00'));
    expect(lastHighlight()).toEqual({ textureId: 'parts1', color: '#00ff00' });
    await user.click(areaCombobox());
    expect(chosenOption()).toBe('Krček');
  });

  it('a click on the selected area again keeps it selected (no toggle by clicking the model)', async () => {
    const user = userEvent.setup();
    await viewer();
    await chooseArea(user, 'Krček');
    act(() => scene.callbacks!.onAreaPicked!(pick('#00ff00')));
    expect(lastHighlight()).toEqual({ textureId: 'parts1', color: '#00ff00' });
  });

  it('with nothing selected, a click on a colour that is no area says so and selects nothing', async () => {
    const onAreaSelect = vi.fn();
    await viewer({ onAreaSelect });
    act(() => scene.callbacks!.onAreaPicked!(pick('#123456')));
    expect(onAreaSelect).not.toHaveBeenCalled();
    expect(screen.getByText('Kliknutím vybraná barva neodpovídá žádné oblasti.')).toBeTruthy();
    expect(lastHighlight()).toBeNull();
  });

  it('controlled hosts (quiz editor) are not told to clear their area by a click beside it', async () => {
    const onAreaSelect = vi.fn();
    await viewer({ highlightedArea: areas[0]!, onAreaSelect });
    act(() => scene.callbacks!.onAreaPicked!(pick('#123456')));
    expect(onAreaSelect).not.toHaveBeenCalled();
  });
});

describe('#615 a highlight that cannot be drawn (its worker does not load)', () => {
  it('leaves the model as it is, says the area is not highlighted, and tries the next one', async () => {
    const user = userEvent.setup();
    const onError = vi.fn();
    await viewer({ onError });
    await chooseArea(user, 'Hlavice');
    const error = new Error('Mask worker failed');

    const { onError: viewerError } = scene.callbacks as unknown as Required<
      NonNullable<ConstructorParameters<typeof ViewerController>[0]>
    >;
    act(() => viewerError(error, { modelId: 'femur', highlight: 'parts1:#ff0000::' }));

    expect(screen.queryByText('Model se nepodařilo zobrazit')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Zkusit znovu' })).toBeNull();
    expect(screen.getByText(/Vybraná oblast: Hlavice \(není zvýrazněná, zvýraznění se nepodařilo\)/)).toBeTruthy();
    expect(screen.getByTestId('selection-row').getAttribute('data-failed')).toBe('true');
    expect(onError).toHaveBeenCalledWith(error);

    await chooseArea(user, 'Krček');
    expect(screen.queryByText(/není zvýrazněná/)).toBeNull();
    expect(screen.getByTestId('selection-row').hasAttribute('data-failed')).toBe(false);
    await chooseArea(user, 'Hlavice');
    expect(screen.queryByText(/není zvýrazněná/)).toBeNull();
  });

  const fail = (highlight: string) => {
    const { onError } = scene.callbacks as unknown as Required<
      NonNullable<ConstructorParameters<typeof ViewerController>[0]>
    >;
    act(() => onError(new Error('Mask worker failed'), { modelId: 'femur', highlight }));
  };

  it('a late failure of the highlight before is not said of the next one', async () => {
    const user = userEvent.setup();
    await viewer();
    await chooseArea(user, 'Hlavice');
    await chooseArea(user, 'Krček');
    fail('parts1:#ff0000::');
    expect(screen.queryByText(/není zvýrazněná/)).toBeNull();
  });

  it('the same area picked again is tried again', async () => {
    const user = userEvent.setup();
    await viewer();
    await chooseArea(user, 'Hlavice');
    fail('parts1:#ff0000::');
    scene.retry = true;

    await chooseArea(user, 'Hlavice');

    expect(scene.retries.at(-1)).toBe('parts1:#ff0000');
    expect(screen.queryByText(/není zvýrazněná/)).toBeNull();
    fail('parts1:#ff0000::');
    expect(screen.getByText(/není zvýrazněná/)).toBeTruthy();
  });

  it('a result with only the correct area says that it is not drawn', async () => {
    await viewer({ highlightedArea: null, correctArea: { textureId: 'parts1', color: '#ff0000' } });
    fail('::parts1:#ff0000');
    expect(screen.getByTestId('correct-area').textContent).toContain('zvýraznění se nepodařilo');
  });

  it('the failed drawing of one correct area is not said of the next question’s', async () => {
    const correct = (color: string) => (
      <ModelViewer
        models={[femur]}
        activeModelId="femur"
        activeTextureId="parts1"
        areas={areas}
        orientation={{ front: '+z', up: '+y' }}
        highlightedArea={null}
        correctArea={{ textureId: 'parts1', color }}
        detectWebGL2={() => true}
      />
    );
    const view = await renderWithI18n(correct('#ff0000'));
    await waitFor(() => expect(scene.callbacks).not.toBeNull());
    fail('::parts1:#ff0000');
    view.update(correct('#00ff00'));
    expect(screen.getByTestId('correct-area').textContent).not.toContain('nepodařilo');
  });
});

describe('#243 areas of the shown texture only', () => {
  it('the main texture without areas offers no area control at all', async () => {
    const user = userEvent.setup();
    await viewer({ activeTextureId: null });
    expect(screen.queryByRole('combobox', { name: 'Oblasti modelu' })).toBeNull();
    expect(await offeredAreaNames(user)).toEqual([]);
  });

  it('a secondary texture offers exactly its own areas', async () => {
    const user = userEvent.setup();
    await viewer({ activeTextureId: 'parts2' });
    expect(await offeredAreaNames(user)).toEqual(['Diafýza', 'Epifýza']);
  });

  it('switching textures offers the new texture`s areas and drops a selection of the previous one', async () => {
    const user = userEvent.setup();
    const onAreaSelect = vi.fn();
    function Host() {
      const [texture, setTexture] = useState<string | null>('parts1');
      return (
        <>
          <button type="button" onClick={() => setTexture('parts2')}>
            parts2
          </button>
          <button type="button" onClick={() => setTexture(null)}>
            main
          </button>
          <ModelViewer
            models={[femur]}
            activeModelId="femur"
            activeTextureId={texture}
            areas={areas}
            onAreaSelect={onAreaSelect}
            detectWebGL2={() => true}
          />
        </>
      );
    }
    await renderWithI18n(<Host />);
    await waitFor(() => expect(scene.callbacks).not.toBeNull());
    await chooseArea(user, 'Hlavice');

    await user.click(screen.getByRole('button', { name: 'parts2' }));

    expect(onAreaSelect).toHaveBeenLastCalledWith(null);
    expect(lastHighlight()).toBeNull();
    expect(scene.syncs.at(-1)?.textureId).toBe('parts2');
    expect(chosenOption()).toBeNull();
    expect(await offeredAreaNames(user)).toEqual(['Diafýza', 'Epifýza']);
    await user.click(screen.getByRole('option', { name: 'Epifýza' }));
    expect(lastHighlight()).toEqual({ textureId: 'parts2', color: '#0000ff' });

    await user.click(screen.getByRole('button', { name: 'main' }));
    expect(screen.queryByRole('combobox', { name: 'Oblasti modelu' })).toBeNull();
    expect(lastHighlight()).toBeNull();
  });

  it('a pick is matched against the shown texture only: the same colour on another texture is not its area', async () => {
    const onAreaSelect = vi.fn();
    await viewer({ activeTextureId: 'parts2', onAreaSelect });
    act(() => scene.callbacks!.onAreaPicked!(pick('#ff0000', 'parts2')));
    expect(onAreaSelect).toHaveBeenLastCalledWith(areas[2], pick('#ff0000', 'parts2'));
  });

  it('a host without a texture switch (chapter) offers every area and keeps area links working', async () => {
    const user = userEvent.setup();
    const ref = { current: null as null | import('../../src/react/ModelViewer').ModelViewerHandle };
    await renderWithI18n(
      <ModelViewer ref={ref} models={[femur]} activeModelId="femur" areas={areas} detectWebGL2={() => true} />,
    );
    await waitFor(() => expect(ref.current).not.toBeNull());
    expect(await offeredAreaNames(user)).toEqual(['Hlavice', 'Krček', 'Diafýza', 'Epifýza']);
    await user.keyboard('{Escape}');
    let done = false;
    act(() => void (done = ref.current!.highlightArea('femur', 'parts2', '#0000FF')));
    expect(done).toBe(true);
    expect(lastHighlight()).toEqual({ textureId: 'parts2', color: '#0000ff' });
    expect(chosenOption()).toBe('Epifýza');
    // #268: the host (or the panel) can fly back to the selected area through the same focus.
    expect(await ref.current!.focusSelectedArea!()).toBe(true);
    expect(scene.focusCalls).toBe(1);
  });
});

describe('#251 quiz: highlights on the question texture, explained', () => {
  it('the quiz mode reaches the scene as highlightOn "shown" with the question texture; the legend explains selection and outline', async () => {
    const letters = [
      { textureId: 'parts1', color: '#ff0000', letter: 'A' },
      { textureId: 'parts1', color: '#00ff00', letter: 'B' },
    ];
    await viewer({
      // The quiz mode, as a host passes it.
      ...({ mode: 'quiz' } as object),
      areas: letters,
      highlightedArea: letters[0]!,
      correctArea: { textureId: 'parts1', color: '#00ff00' },
    });
    await waitFor(() =>
      expect(scene.syncs.at(-1)).toMatchObject({
        textureId: 'parts1',
        highlight: { textureId: 'parts1', color: '#ff0000' },
        correctArea: { textureId: 'parts1', color: '#00ff00' },
        highlightOn: 'shown',
      }),
    );
    // Nothing about a model that is not drawn yet.
    expect(screen.queryByTestId('selection-legend')).toBeNull();
    act(() => scene.callbacks!.onModelRendered!('femur'));
    expect(screen.getByTestId('selection-legend').textContent).toBe(
      'Vybraná oblast zůstává v barvě, ostatní oblasti jsou ztlumené.',
    );
    expect(screen.getByTestId('correct-area').textContent).toBe(
      'Správná oblast: B. Na modelu je obtažená černobílou přerušovanou čarou a šrafovaná. Zaměřit správnou oblast',
    );
    // #1001: both areas can be found: the correct one is shown on request.
    act(() => void screen.getByRole('button', { name: 'Zaměřit správnou oblast' }).click());
    expect(scene.correctCalls).toBe(1);
  });

  it('other hosts keep the main-texture highlight and get no selection legend', async () => {
    const user = userEvent.setup();
    await viewer();
    await chooseArea(user, 'Hlavice');
    expect(scene.syncs.at(-1)?.highlightOn).toBeUndefined();
    expect(screen.queryByTestId('selection-legend')).toBeNull();
  });
});

describe('#476 another model drops the selection of the previous model', () => {
  /** A second model with areas of its own (another texture id, as every model has: textures belong to their model). */
  const sphere = { id: 'sphere', url: '/api/models/sphere/files/s1', mainTextureUrl: '/main.png' };
  const sphereAreas: ViewerArea[] = [{ textureId: 'sphere-parts', color: '#ff0000', label: 'Pól' }];
  const modelOf: Record<string, readonly ViewerArea[]> = { femur: areas, sphere: sphereAreas, bare: [] };

  /** The chapter reader: no texture switch, the model and its areas change with the subchapter. */
  function Reader({
    onAreaSelect,
    viewerRef,
    webgl = true,
  }: {
    onAreaSelect?: ExploreViewerProps['onAreaSelect'];
    viewerRef?: ExploreViewerProps['ref'];
    webgl?: boolean;
  }) {
    const [model, setModel] = useState('femur');
    return (
      <>
        <button type="button" onClick={() => setModel('sphere')}>
          sphere
        </button>
        {/* As the reader switches: the router applies a change of the address in a transition. */}
        <button type="button" onClick={() => startTransition(() => setModel('sphere'))}>
          sphere later
        </button>
        <button type="button" onClick={() => setModel('bare')}>
          bare
        </button>
        <button type="button" onClick={() => setModel('femur')}>
          femur
        </button>
        <ModelViewer
          ref={viewerRef}
          models={[femur, sphere, { id: 'bare', url: '/api/models/bare/files/b1' }]}
          activeModelId={model}
          areas={modelOf[model]!}
          {...(onAreaSelect ? { onAreaSelect } : {})}
          detectWebGL2={() => webgl}
        />
      </>
    );
  }

  /** Switches the model the way the reader does: the host changes `activeModelId` (and the areas with it). */
  const switchTo = (name: string) => act(() => screen.getByRole('button', { name }).click());

  it('clears the selection, never asks the scene for the old area on the new model and logs nothing', async () => {
    const user = userEvent.setup();
    const onAreaSelect = vi.fn();
    const error = vi.spyOn(console, 'error');
    const warn = vi.spyOn(console, 'warn');
    await renderWithI18n(<Reader onAreaSelect={onAreaSelect} />);
    await waitFor(() => expect(scene.callbacks).not.toBeNull());
    await chooseArea(user, 'Hlavice');
    expect(lastHighlight()).toEqual({ textureId: 'parts1', color: '#ff0000' });
    onAreaSelect.mockClear();

    switchTo('sphere');

    // No sync ever pairs the new model with the previous model's area (its mask is not on that model).
    expect(scene.syncs.filter((s) => s.activeModelId === 'sphere').map((s) => s.highlight ?? null)).toEqual(
      scene.syncs.filter((s) => s.activeModelId === 'sphere').map(() => null),
    );
    expect(scene.syncs.at(-1)).toMatchObject({ activeModelId: 'sphere', highlight: null });
    expect(chosenOption()).toBeNull();
    expect(chosenOption()).toBeNull();
    expect(screen.queryByText('Vybraná oblast: Hlavice')).toBeNull();
    // The host hears of it once, like after a texture switch (#243).
    expect(onAreaSelect).toHaveBeenCalledTimes(1);
    expect(onAreaSelect).toHaveBeenLastCalledWith(null);
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    error.mockRestore();
    warn.mockRestore();

    // The new model's areas work as before.
    await chooseArea(user, 'Pól');
    expect(lastHighlight()).toEqual({ textureId: 'sphere-parts', color: '#ff0000' });
  });

  it('without WebGL 2 the fallback list drops the selection on another model too', async () => {
    const user = userEvent.setup();
    await renderWithI18n(<Reader webgl={false} />);
    await chooseArea(user, 'Hlavice');
    expect(chosenOption()).toBe('Hlavice');

    switchTo('sphere');

    expect(chosenOption()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Zrušit výběr oblasti' })).toBeNull();
    expect(screen.queryByText('Vybraná oblast: Hlavice')).toBeNull();
    expect(await offeredAreaNames(user)).toEqual(['Pól']);
  });

  it('a model switch without a selection tells the host nothing and drops a "no area" line', async () => {
    const onAreaSelect = vi.fn();
    await renderWithI18n(<Reader onAreaSelect={onAreaSelect} />);
    await waitFor(() => expect(scene.callbacks).not.toBeNull());
    // A click on a colour of no area says so (#242); that line is about the previous model and goes with it.
    act(() => scene.callbacks!.onAreaPicked!(pick('#123456')));
    expect(screen.getByText('Kliknutím vybraná barva neodpovídá žádné oblasti.')).toBeTruthy();
    switchTo('sphere');
    expect(screen.queryByText('Kliknutím vybraná barva neodpovídá žádné oblasti.')).toBeNull();
    expect(onAreaSelect).not.toHaveBeenCalled();
    expect(lastHighlight()).toBeNull();
  });

  it('an area link to the next model (a waiting highlight, #48) still applies once that model is shown', async () => {
    const user = userEvent.setup();
    const ref = { current: null as null | import('../../src/react/ModelViewer').ModelViewerHandle };
    await renderWithI18n(<Reader viewerRef={ref} />);
    await waitFor(() => expect(ref.current).not.toBeNull());
    await chooseArea(user, 'Hlavice');
    act(() => void ref.current!.highlightArea('sphere', 'sphere-parts', '#ff0000'));

    switchTo('sphere');

    expect(lastHighlight()).toEqual({ textureId: 'sphere-parts', color: '#ff0000' });
    expect(chosenOption()).toBe('Pól');
  });

  // The e2e failure of #699: the subchapter opens on the area and the reader presses its link. The press sets the area
  // that is already set, which React keeps waiting; the switch's transition must not bring it back.
  it.each([1, 2, 3, 4, 5])(
    'highlighted %i time(s) by the host, it does not follow to the next model',
    async (times) => {
      const onAreaSelect = vi.fn();
      const ref = { current: null as null | import('../../src/react/ModelViewer').ModelViewerHandle };
      await renderWithI18n(<Reader viewerRef={ref} onAreaSelect={onAreaSelect} />);
      await waitFor(() => expect(ref.current).not.toBeNull());
      for (let i = 0; i < times; i++) act(() => void ref.current!.highlightArea('femur', 'parts1', '#ff0000'));

      switchTo('sphere later');

      await waitFor(() => expect(chosenOption()).toBeNull());
      expect(lastHighlight()).toBeNull();
      expect(onAreaSelect).toHaveBeenLastCalledWith(null);
    },
  );

  it.each([3, 4])('without WebGL 2, highlighted %i times, it does not follow either', async (times) => {
    const ref = { current: null as null | import('../../src/react/ModelViewer').ModelViewerHandle };
    await renderWithI18n(<Reader viewerRef={ref} webgl={false} />);
    await waitFor(() => expect(ref.current).not.toBeNull());
    for (let i = 0; i < times; i++) act(() => void ref.current!.highlightArea('femur', 'parts1', '#ff0000'));

    switchTo('sphere later');

    await waitFor(() => expect(chosenOption()).toBeNull());
    expect(screen.queryByRole('button', { name: 'Zrušit výběr oblasti' })).toBeNull();
  });

  it.each([true, false])('highlighted again and again, another area texture drops it too (WebGL %s)', async (webgl) => {
    const ref = { current: null as null | import('../../src/react/ModelViewer').ModelViewerHandle };
    function Detail() {
      const [texture, setTexture] = useState('parts1');
      return (
        <>
          <button type="button" onClick={() => startTransition(() => setTexture('parts2'))}>
            parts2
          </button>
          <button type="button" onClick={() => startTransition(() => setTexture('parts1'))}>
            parts1
          </button>
          <ModelViewer
            ref={ref}
            models={[femur]}
            activeModelId="femur"
            activeTextureId={texture}
            areas={areas}
            orientation={{ front: '+z', up: '+y' }}
            detectWebGL2={() => webgl}
          />
        </>
      );
    }
    await renderWithI18n(<Detail />);
    await waitFor(() => expect(ref.current).not.toBeNull());
    if (webgl) await waitFor(() => expect(scene.callbacks).not.toBeNull());
    for (let i = 0; i < 4; i++) act(() => void ref.current!.highlightArea('femur', 'parts1', '#ff0000'));

    switchTo('parts2');
    await waitFor(() => expect(chosenOption()).toBeNull());
    // Back on the first texture nothing is selected: the drop is for good.
    switchTo('parts1');
    await act(() => Promise.resolve());
    expect(chosenOption()).toBeNull();
  });

  it('a controlled host (quiz) keeps its own highlight and is not told to clear it', async () => {
    const onAreaSelect = vi.fn();
    function Quiz() {
      const [model, setModel] = useState('femur');
      const shown = model === 'femur' ? areas : sphereAreas;
      return (
        <>
          <button type="button" onClick={() => setModel('sphere')}>
            sphere
          </button>
          <ModelViewer
            models={[femur, sphere]}
            activeModelId={model}
            areas={shown}
            highlightedArea={shown[0]!}
            onAreaSelect={onAreaSelect}
            detectWebGL2={() => true}
          />
        </>
      );
    }
    await renderWithI18n(<Quiz />);
    await waitFor(() => expect(scene.callbacks).not.toBeNull());
    // A click on the model also sets the viewer's own selection; it is not the host's to clear.
    act(() => scene.callbacks!.onAreaPicked!(pick('#00ff00')));
    onAreaSelect.mockClear();

    switchTo('sphere');

    expect(onAreaSelect).not.toHaveBeenCalled();
    expect(scene.syncs.at(-1)).toMatchObject({
      activeModelId: 'sphere',
      highlight: { textureId: 'sphere-parts', color: '#ff0000' },
    });
  });

  it('focus on the area clear button goes to the area combobox when the switch removes the button', async () => {
    const user = userEvent.setup();
    await renderWithI18n(<Reader />);
    await waitFor(() => expect(scene.callbacks).not.toBeNull());
    await chooseArea(user, 'Hlavice');
    const clear = screen.getByRole('button', { name: 'Zrušit výběr oblasti' });
    act(() => clear.focus());

    switchTo('sphere');

    expect(screen.queryByRole('button', { name: 'Zrušit výběr oblasti' })).toBeNull();
    expect(document.activeElement).toBe(areaCombobox());
  });

  it('focus elsewhere on the page stays where it is', async () => {
    const user = userEvent.setup();
    await renderWithI18n(<Reader />);
    await waitFor(() => expect(scene.callbacks).not.toBeNull());
    await chooseArea(user, 'Hlavice');
    // The combobox stays (only its clear button goes) …
    const next = screen.getByRole('button', { name: 'sphere' });
    act(() => next.focus());
    switchTo('sphere');
    expect(screen.queryByRole('button', { name: 'Zrušit výběr oblasti' })).toBeNull();
    expect(document.activeElement).toBe(next);
    // … or the whole list goes with a model without areas.
    switchTo('femur');
    await chooseArea(user, 'Hlavice');
    const bare = screen.getByRole('button', { name: 'bare' });
    act(() => bare.focus());
    switchTo('bare');
    expect(document.activeElement).toBe(bare);
  });
});

describe('#480 a click picks the offered areas while the main texture is shown', () => {
  const pickAreas = () => scene.callbacks!.getPickAreas!();

  it('a host without a texture switch (the chapter reader) offers every area for picking', async () => {
    await viewer({ activeTextureId: undefined });
    expect(pickAreas()).toEqual(areas.map(({ textureId, color }) => ({ textureId, color })));
  });

  it('the first click in the reader selects the picked area, and a click after a clear selects again', async () => {
    const user = userEvent.setup();
    const onAreaSelect = vi.fn();
    await viewer({ activeTextureId: undefined, onAreaSelect });

    act(() => scene.callbacks!.onAreaPicked!(pick('#0000ff', 'parts2')));
    expect(onAreaSelect).toHaveBeenLastCalledWith(areas[3], pick('#0000ff', 'parts2'));
    expect(lastHighlight()).toEqual({ textureId: 'parts2', color: '#0000ff' });

    await user.click(screen.getByRole('button', { name: 'Zrušit výběr oblasti' }));
    expect(lastHighlight()).toBeNull();
    expect(pickAreas()).toHaveLength(areas.length);
    act(() => scene.callbacks!.onAreaPicked!(pick('#ff0000', 'parts1')));
    expect(onAreaSelect).toHaveBeenLastCalledWith(areas[0], pick('#ff0000', 'parts1'));
  });

  it('the models detail on its main texture offers no area, so a click there picks none', async () => {
    await viewer({ activeTextureId: null });
    expect(pickAreas()).toEqual([]);
  });

  it('with an areas texture shown only its areas are offered', async () => {
    await viewer({ activeTextureId: 'parts2' });
    expect(pickAreas()).toEqual([
      { textureId: 'parts2', color: '#ff0000' },
      { textureId: 'parts2', color: '#0000ff' },
    ]);
  });

  it('in the quiz mode only the areas with a letter are offered', async () => {
    const lettered = [{ ...areas[0]!, letter: 'A' }, areas[1]!];
    await viewer({ ...({ mode: 'quiz' } as object), activeTextureId: undefined, areas: lettered });
    expect(pickAreas()).toEqual([{ textureId: 'parts1', color: '#ff0000' }]);
  });

  it('follows the areas the host passes now', async () => {
    const user = userEvent.setup();
    function Host() {
      const [shown, setShown] = useState<readonly ViewerArea[]>([areas[0]!]);
      return (
        <>
          <button type="button" onClick={() => setShown(areas)}>
            all
          </button>
          <ModelViewer models={[femur]} activeModelId="femur" areas={shown} detectWebGL2={() => true} />
        </>
      );
    }
    await renderWithI18n(<Host />);
    await waitFor(() => expect(scene.callbacks).not.toBeNull());
    expect(pickAreas()).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'all' }));
    expect(pickAreas()).toHaveLength(areas.length);
  });
});
