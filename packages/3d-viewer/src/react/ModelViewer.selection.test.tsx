import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AreaPick, SceneCallbacks } from '../scene/types';
import type { ViewerSelection } from '../scene/ViewerController';
import { areaCombobox, chooseArea, chosenOption, offeredAreaNames } from '../test/areas';
import { renderWithI18n } from '../test/i18n';
import type { ViewerArea } from './areas';
import { ModelViewer, type ModelViewerProps } from './ModelViewer';

// #242 (a drag or a click elsewhere must not drop the selected area) and #243 (only the areas of the shown texture are
// offered). The scene is replaced by a fake controller: these are rules of the React layer, the click-vs-drag
// threshold itself is tested in EventManager.test.ts.

const scene = vi.hoisted(() => ({
  callbacks: null as null | (SceneCallbacks & { onAreaPicked?: (pick: AreaPick) => void }),
  syncs: [] as ViewerSelection[],
  focusCalls: 0,
}));

vi.mock('../scene/ViewerController', () => ({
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
    setBackground() {
      return Promise.resolve();
    }
    restoreDefaultBackground() {
      return Promise.resolve();
    }
    cancelLoading() {}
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
});

/** femur.1001 (main, no areas), femur.1001-parts1 and -parts2 with their own areas – the user's model in #243. */
const areas: ViewerArea[] = [
  { textureId: 'parts1', color: '#ff0000', label: 'Hlavice' },
  { textureId: 'parts1', color: '#00ff00', label: 'Krček' },
  { textureId: 'parts2', color: '#ff0000', label: 'Diafýza' },
  { textureId: 'parts2', color: '#0000ff', label: 'Epifýza' },
];
const femur = { id: 'femur', url: '/api/models/femur/files/f1' };

const pick = (color: string, textureId: string | null = 'parts1'): AreaPick => ({
  modelId: 'femur',
  textureId,
  color,
  questionId: null,
});

async function viewer(props: Partial<ModelViewerProps> = {}) {
  const result = await renderWithI18n(
    <ModelViewer
      models={[femur]}
      activeModelId="femur"
      activeTextureId="parts1"
      areas={areas}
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
    expect((areaCombobox() as HTMLInputElement).value).toBe('');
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
    const ref = { current: null as null | import('./ModelViewer').ModelViewerHandle };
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
    expect((areaCombobox() as HTMLInputElement).value).toBe('Epifýza');
    // #268: the host (or the panel) can fly back to the selected area through the same focus.
    expect(await ref.current!.focusSelectedArea!()).toBe(true);
    expect(scene.focusCalls).toBe(1);
  });
});

describe('#251 quiz: highlights on the question texture, explained', () => {
  it('highlightOn="shown" reaches the scene with the question texture; the legend explains selection and outline', async () => {
    const letters: ViewerArea[] = [
      { textureId: 'parts1', color: '#ff0000', letter: 'A' },
      { textureId: 'parts1', color: '#00ff00', letter: 'B' },
    ];
    await viewer({
      areas: letters,
      areaLabels: 'letters',
      areaList: 'hidden',
      highlightedArea: letters[0]!,
      correctArea: { textureId: 'parts1', color: '#00ff00' },
      highlightOn: 'shown',
    });
    await waitFor(() =>
      expect(scene.syncs.at(-1)).toMatchObject({
        textureId: 'parts1',
        highlight: { textureId: 'parts1', color: '#ff0000' },
        correctArea: { textureId: 'parts1', color: '#00ff00' },
        highlightOn: 'shown',
      }),
    );
    expect(screen.getByTestId('selection-legend').textContent).toBe(
      'Vybraná oblast zůstává v barvě, ostatní oblasti jsou ztlumené.',
    );
    expect(screen.getByTestId('correct-area').textContent).toBe(
      'Správná oblast: B Na modelu je obtažená černobílou přerušovanou čarou a šrafovaná.',
    );
  });

  it('other hosts keep the main-texture highlight and get no selection legend', async () => {
    const user = userEvent.setup();
    await viewer();
    await chooseArea(user, 'Hlavice');
    expect(scene.syncs.at(-1)?.highlightOn).toBeUndefined();
    expect(screen.queryByTestId('selection-legend')).toBeNull();
  });
});
