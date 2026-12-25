// What a retry and a switch leave behind, as the user and the host see it. The controller is replaced.
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewerController } from '../../src/scene/ViewerController';
import { renderWithI18n } from '../i18n';
import { ModelViewer, type ExploreViewerProps, type ModelViewerHandle } from '../../src/react/ModelViewer';
import { PARTS_TEXTURE_STORAGE_KEY } from '../../src/react/partsTexture';

type Callbacks = Required<NonNullable<ConstructorParameters<typeof ViewerController>[0]>>;
const made = vi.hoisted(() => ({
  callbacks: [] as unknown[],
  modes: [] as string[][],
}));

vi.mock('../../src/scene/ViewerController', () => ({
  ViewerController: class {
    private readonly modes: string[] = [];
    constructor(callbacks: unknown) {
      made.callbacks.push(callbacks);
      made.modes.push(this.modes);
    }
    init = () => Promise.resolve();
    getCameraActions = () => null;
    getView = () => null;
    sync = () => {};
    dispose = () => {};
    retryHighlight = () => false;
    setMaskOpacity = () => {};
    setPartsTextureMode = (mode: string) => void this.modes.push(mode);
    setCallouts = () => {};
    clearCallouts = () => {};
    computeAreaAnchors = () => Promise.resolve([]);
    setCalloutSelected = () => {};
  },
}));

const models = [
  { id: 'a', url: '/a.glb', mainTextureUrl: '/a.png' },
  { id: 'b', url: '/b.glb', mainTextureUrl: '/b.png' },
];
const areas = [{ textureId: 'parts', color: '#ff0000', label: 'Hlavice' }];
const textures = [
  { id: null, label: 'Povrch' },
  { id: 'parts', label: 'Části' },
  { id: 'other', label: 'Jiná' },
];

const scene = () => made.callbacks.at(-1) as Callbacks;
const canvas = () => document.querySelector('canvas')!;
const PICKED = 'Kliknutím vybraná barva neodpovídá žádné oblasti.';
const FAILED = /zvýraznění se nepodařilo/;

async function show(props: Partial<ExploreViewerProps> = {}) {
  const ref = createRef<ModelViewerHandle>();
  const onAreaSelect = vi.fn();
  const viewer = (next: Partial<ExploreViewerProps>) => (
    <ModelViewer
      ref={ref}
      models={models}
      activeModelId="a"
      areas={areas}
      textures={textures}
      activeTextureId="parts"
      onTextureChange={() => {}}
      onAreaSelect={onAreaSelect}
      detectWebGL2={() => true}
      {...props}
      {...next}
    />
  );
  const result = await renderWithI18n(viewer({}));
  await waitFor(() => expect(made.callbacks).toHaveLength(1));
  await act(async () => {});
  act(() => scene().onModelRendered('a'));
  return {
    handle: () => ref.current!,
    onAreaSelect,
    update: (next: Partial<ExploreViewerProps>) => result.update(viewer(next)),
  };
}

/** The context is lost and "Zkusit znovu" pressed: a new scene. */
async function retry() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  act(() => void canvas().dispatchEvent(new Event('webglcontextlost')));
  await act(() => vi.advanceTimersByTimeAsync(1_100));
  vi.useRealTimers();
  await userEvent.click(screen.getByRole('button', { name: 'Zkusit znovu' }));
  await act(async () => {});
}

const click = (color: string) =>
  act(() => scene().onAreaPicked({ modelId: 'a', textureId: 'parts', color, questionId: null }));

beforeEach(() => {
  window.localStorage.clear();
  made.callbacks = [];
  made.modes = [];
});
afterEach(() => vi.useRealTimers());

describe('after "Zkusit znovu" of a lost context', () => {
  it('names L on the new canvas', async () => {
    await show({ areaCallouts: true });
    expect(canvas().getAttribute('aria-keyshortcuts')!.split(' ')).toContain('L');
    await retry();
    expect(canvas().getAttribute('aria-keyshortcuts')!.split(' ')).toContain('L');
  });

  it('says nothing of the old highlight and click', async () => {
    await show();
    click('#ff0000');
    act(() => scene().onError(new Error('broken'), { modelId: 'a', highlight: 'parts:#ff0000::' }));
    click('#000000');
    const row = screen.getByTestId('selection-row');
    expect(row.textContent).toMatch(FAILED);
    expect(row.textContent).toContain(PICKED);
    await retry();
    expect(row.textContent).toContain('Hlavice');
    expect(row.textContent).not.toMatch(FAILED);
    expect(row.textContent).not.toContain(PICKED);
  });

  it('tells the new scene nothing of a mode that is the one it starts with', async () => {
    window.localStorage.setItem(PARTS_TEXTURE_STORAGE_KEY, 'over-main');
    await show();
    await userEvent.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Textura oblastí' }), 'as-is');
    expect(made.modes[0]).toEqual(['over-main', 'as-is']);
    await retry();
    expect(made.modes).toHaveLength(2);
    expect(made.modes[1]).toEqual([]);
  });
});

describe('a switch of the texture', () => {
  it('forgets a highlight that waits for another model', async () => {
    const { handle, onAreaSelect, update } = await show();
    click('#ff0000');
    expect(handle().highlightArea('b', 'parts', '#ff0000')).toBe(false);
    update({ activeTextureId: 'other' });
    onAreaSelect.mockClear();
    update({ activeTextureId: 'other', activeModelId: 'b' });
    expect(onAreaSelect).not.toHaveBeenCalled();
  });
});
