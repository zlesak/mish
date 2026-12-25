import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { AppLocaleProvider } from '@mish/ui/locale';
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Suspense, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PartsTextureMode, SceneCallbacks } from '../../src/scene/types';
import { renderWithI18n } from '../i18n';
import type { ViewerArea } from '../../src/react/areas';
import { ModelViewer, type ExploreViewerProps } from '../../src/react/ModelViewer';
import { PARTS_TEXTURE_STORAGE_KEY } from '../../src/react/partsTexture';

// #455 "Textura oblastí" in the "Vzhled" panel (MOD-035): offered with a texture switch, remembered in the browser,
// never offered nor applied in a quiz, hidden without WebGL 2. The scene is a recording stand-in (jsdom has no WebGL):
// what the viewer asks the controller for is what is checked; the blend itself is tested in partsBlend.test.ts,
// ThreeJSScene.parts.test.ts and on a real GPU in the story `PartsTextureOverMain`.

const sc = vi.hoisted(() => ({ modes: [] as string[], callbacks: null as null | SceneCallbacks }));

vi.mock('../../src/scene/ViewerController', () => ({
  ViewerController: class {
    constructor(callbacks: SceneCallbacks) {
      sc.callbacks = callbacks;
    }
    init() {
      return new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    getCameraActions() {
      return null;
    }
    sync() {}
    focusSelectedArea() {
      return Promise.resolve(false);
    }
    retryHighlight() {
      return false;
    }
    setMaskOpacity() {}
    setBackground() {
      return Promise.resolve();
    }
    restoreDefaultBackground() {
      return Promise.resolve();
    }
    setPartsTextureMode(mode: string) {
      sc.modes.push(mode);
      return Promise.resolve();
    }
    cancelLoading() {}
    getView() {
      return null;
    }
    restoreView() {
      return Promise.resolve();
    }
    dispose() {}
  },
}));

const LABEL = 'Textura oblastí';
const NOT_HERE = 'Průhledná proti hlavní textuře u této textury oblastí nejde, zobrazuje se tak, jak je.';
const FAILED = 'Průhlednou texturu oblastí se nepodařilo zobrazit, zobrazuje se tak, jak je.';
/** The polite status under the choice (always there; empty without a note). */
const status = () => choice()!.parentElement!.querySelector('[role="status"]')!.textContent;
/** What the choice is described by (its note), `null` without one. */
const description = () => {
  const id = choice()!.getAttribute('aria-describedby');
  return id ? document.getElementById(id)!.textContent : null;
};
const overOption = () => [...choice()!.options].find((option) => option.value === 'over-main')!;
const areas: ViewerArea[] = [{ textureId: 'mask', color: '#ff0000', label: 'Hlavice' }];
const TEXTURES = [
  { id: null, label: 'Povrch' },
  { id: 'mask', label: 'Části' },
];
const detail: Partial<ExploreViewerProps> = {
  activeTextureId: 'mask',
  textures: TEXTURES,
  onTextureChange: () => undefined,
};

const viewerOf = (props: Partial<ExploreViewerProps>) => (
  <ModelViewer
    models={[{ id: 'm1', url: '/m1.glb', mainTextureUrl: '/main.png', textures: [{ id: 'mask', url: '/mask.png' }] }]}
    activeModelId="m1"
    areas={areas}
    detectWebGL2={() => true}
    {...props}
  />
);
/** The same providers as {@link renderWithI18n}, for a rerender. */
async function withI18n(ui: ReactElement) {
  i18n ??= createI18n({ language: 'cs', namespaces: ['viewer'] });
  return (
    <I18nextProvider i18n={await i18n}>
      <AppLocaleProvider>
        <Suspense fallback={null}>{ui}</Suspense>
      </AppLocaleProvider>
    </I18nextProvider>
  );
}
let i18n: Promise<I18n> | null = null;

async function viewer(props: Partial<ExploreViewerProps> = detail) {
  const result = await renderWithI18n(viewerOf(props));
  await screen.findByRole('application');
  // The controller is ready (its init resolves on the next task) and the effects have run.
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
  return result;
}

const choice = () => screen.queryByRole('combobox', { name: LABEL, hidden: true }) as HTMLSelectElement | null;
/** What the scene shows: it starts "as-is" and is told only of a change. */
const lastMode = () => (sc.modes.at(-1) ?? 'as-is') as PartsTextureMode;

beforeEach(() => {
  window.localStorage.clear();
  sc.modes = [];
  sc.callbacks = null;
});
afterEach(() => window.localStorage.clear());

describe('#455 the choice in "Vzhled"', () => {
  it('is a labelled select in the folded panel, "Tak, jak je" by default, and the scene shows areas textures as they are', async () => {
    const user = userEvent.setup();
    await viewer();
    await user.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    const select = choice()!;
    expect(select).toBeTruthy();
    expect(select.value).toBe('as-is');
    expect([...select.options].map((o) => o.text)).toEqual(['Tak, jak je', 'Průhledná proti hlavní textuře']);
    expect(lastMode()).toBe('as-is');
    expect(window.localStorage.getItem(PARTS_TEXTURE_STORAGE_KEY)).toBeNull();
  });

  it('changing it switches the scene and is remembered; a new viewer starts with the remembered choice', async () => {
    const user = userEvent.setup();
    const first = await viewer();
    await user.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    // A native select after the transparency slider in the Tab order; the focus stays on it after the change.
    await user.tab();
    expect(document.activeElement?.getAttribute('type')).toBe('range');
    await user.tab();
    expect(document.activeElement).toBe(choice());
    await user.selectOptions(choice()!, 'over-main');
    expect(choice()!.value).toBe('over-main');
    expect(document.activeElement).toBe(choice());
    expect(lastMode()).toBe('over-main');
    expect(window.localStorage.getItem(PARTS_TEXTURE_STORAGE_KEY)).toBe('over-main');
    first.unmount();

    sc.modes = [];
    await viewer();
    expect(sc.modes).toEqual(['over-main']);
    await user.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    expect(choice()!.value).toBe('over-main');
    await user.selectOptions(choice()!, 'as-is');
    expect(lastMode()).toBe('as-is');
    expect(window.localStorage.getItem(PARTS_TEXTURE_STORAGE_KEY)).toBe('as-is');
  });

  it('an unreadable storage keeps the default and a failing write keeps the choice for the visit', async () => {
    const user = userEvent.setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    await viewer();
    expect(lastMode()).toBe('as-is');
    await user.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    await user.selectOptions(choice()!, 'over-main');
    expect(lastMode()).toBe('over-main');
    expect(warn).toHaveBeenCalled();
    get.mockRestore();
    set.mockRestore();
    warn.mockRestore();
  });

  it('when the scene cannot show it (code not loaded, a shader error), the choice says "Tak, jak je"; the stored choice stays', async () => {
    const user = userEvent.setup();
    await viewer();
    await user.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    await user.selectOptions(choice()!, 'over-main');
    act(() => sc.callbacks!.onPartsAsIs!());
    expect(choice()!.value).toBe('as-is');
    expect(status()).toBe(FAILED);
    expect(description()).toBe(FAILED);
    expect(window.localStorage.getItem(PARTS_TEXTURE_STORAGE_KEY)).toBe('over-main');
    // Chosen again, the scene tries again.
    await user.selectOptions(choice()!, 'over-main');
    expect(lastMode()).toBe('over-main');
    expect(status()).toBe('');
  });

  it('is not offered without a texture switch (a chapter) – the scene keeps areas textures as they are', async () => {
    window.localStorage.setItem(PARTS_TEXTURE_STORAGE_KEY, 'over-main');
    const user = userEvent.setup();
    await viewer({});
    await user.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    expect(choice()).toBeNull();
    expect(sc.modes).toEqual([]);
  });

  it('is not offered without areas (no CSV: nothing to un-mix the areas texture to) – the scene keeps it as it is', async () => {
    window.localStorage.setItem(PARTS_TEXTURE_STORAGE_KEY, 'over-main');
    const user = userEvent.setup();
    await viewer({ ...detail, areas: [] });
    await user.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    expect(choice()).toBeNull();
    expect(sc.modes).toEqual([]);
  });

  it('the scene gets every area (an areas texture is un-mixed to the colours of its own)', async () => {
    const all: ViewerArea[] = [
      ...areas,
      { textureId: 'mask', color: '#87ffc2', label: 'Krček' },
      { textureId: 'other', color: '#0000fe', label: 'Jinde' },
    ];
    await viewer({ ...detail, areas: all });
    expect(sc.callbacks?.getAreas?.()).toEqual(all);
  });

  it('an areas texture without a CSV: "as it is" with a note, the option disabled; another texture with one shows the remembered choice', async () => {
    window.localStorage.setItem(PARTS_TEXTURE_STORAGE_KEY, 'over-main');
    const user = userEvent.setup();
    const textures = [...TEXTURES, { id: 'plain', label: 'Bez CSV' }];
    const result = await viewer({ ...detail, textures, activeTextureId: 'plain' });
    await user.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    expect(choice()!.value).toBe('as-is');
    expect(overOption().disabled).toBe(true);
    expect(description()).toBe(NOT_HERE);
    // The scene keeps the mode (it shows this texture as it is itself); the remembered choice stays.
    expect(lastMode()).toBe('over-main');
    expect(window.localStorage.getItem(PARTS_TEXTURE_STORAGE_KEY)).toBe('over-main');
    result.rerender(await withI18n(viewerOf({ ...detail, textures, activeTextureId: 'mask' })));
    expect(choice()!.value).toBe('over-main');
    expect(overOption().disabled).toBe(false);
    expect(description()).toBeNull();
  });

  it('a CSV that does not describe the shown texture (the keying says so): that texture alone, with the note', async () => {
    window.localStorage.setItem(PARTS_TEXTURE_STORAGE_KEY, 'over-main');
    const user = userEvent.setup();
    const all: ViewerArea[] = [...areas, { textureId: 'other', color: '#0000fe', label: 'Jinde' }];
    const textures = [...TEXTURES, { id: 'other', label: 'Jiná' }];
    const result = await viewer({ ...detail, textures, areas: all });
    await user.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    expect(choice()!.value).toBe('over-main');
    act(() => sc.callbacks!.onPartsUnavailable!('m1', 'mask', ['#ff0000']));
    expect(choice()!.value).toBe('as-is');
    expect(overOption().disabled).toBe(true);
    expect(status()).toBe(NOT_HERE);
    expect(sc.modes.at(-1)).toBe('over-main');
    result.rerender(await withI18n(viewerOf({ ...detail, textures, areas: all, activeTextureId: 'other' })));
    expect(choice()!.value).toBe('over-main');
    expect(status()).toBe('');
    // Back to it: still known.
    result.rerender(await withI18n(viewerOf({ ...detail, textures, areas: all, activeTextureId: 'mask' })));
    expect(choice()!.value).toBe('as-is');
    expect(window.localStorage.getItem(PARTS_TEXTURE_STORAGE_KEY)).toBe('over-main');
  });

  it('the main texture shown: the remembered choice, no note (it applies to the areas textures)', async () => {
    window.localStorage.setItem(PARTS_TEXTURE_STORAGE_KEY, 'over-main');
    const user = userEvent.setup();
    await viewer({ ...detail, activeTextureId: null });
    await user.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    expect(choice()!.value).toBe('over-main');
    expect(overOption().disabled).toBe(false);
    expect(description()).toBeNull();
  });

  it('two areas textures whose CSV does not describe them: both remembered; an edited CSV is tried again', async () => {
    window.localStorage.setItem(PARTS_TEXTURE_STORAGE_KEY, 'over-main');
    const user = userEvent.setup();
    const all: ViewerArea[] = [...areas, { textureId: 'other', color: '#0000fe', label: 'Jinde' }];
    const textures = [...TEXTURES, { id: 'other', label: 'Jiná' }];
    const result = await viewer({ ...detail, textures, areas: all });
    await user.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    act(() => sc.callbacks!.onPartsUnavailable!('m1', 'mask', ['#ff0000']));
    act(() => sc.callbacks!.onPartsUnavailable!('m1', 'other', ['#0000fe']));
    expect(overOption().disabled).toBe(true);
    result.rerender(await withI18n(viewerOf({ ...detail, textures, areas: all, activeTextureId: 'other' })));
    expect(overOption().disabled).toBe(true);
    // The CSV of the shown texture edited (a form preview): another CSV, not known to fail.
    const edited: ViewerArea[] = [...areas, { textureId: 'other', color: '#00fe00', label: 'Jinde' }];
    result.rerender(await withI18n(viewerOf({ ...detail, textures, areas: edited, activeTextureId: 'other' })));
    expect(choice()!.value).toBe('over-main');
    expect(overOption().disabled).toBe(false);
  });

  it('after a general failure, an areas texture that cannot be shown says so (its note first) and keeps the option disabled', async () => {
    window.localStorage.setItem(PARTS_TEXTURE_STORAGE_KEY, 'over-main');
    const user = userEvent.setup();
    const textures = [...TEXTURES, { id: 'plain', label: 'Bez CSV' }];
    const result = await viewer({ ...detail, textures });
    await user.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    act(() => sc.callbacks!.onPartsAsIs!());
    expect(description()).toBe(FAILED);
    result.rerender(await withI18n(viewerOf({ ...detail, textures, activeTextureId: 'plain' })));
    expect(description()).toBe(NOT_HERE);
    expect(overOption().disabled).toBe(true);
  });

  it('is not offered with only areas textures to switch between (no main texture to show through)', async () => {
    const user = userEvent.setup();
    await viewer({ ...detail, textures: [TEXTURES[1]!, { id: 'other', label: 'Jiná' }] });
    await user.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    expect(choice()).toBeNull();
  });
});

describe('#455 never in a quiz (MOD-035)', () => {
  it.each([
    ['quiz mode', { mode: 'quiz' }],
    ['highlightOn shown', { highlightOn: 'shown' }],
  ])(
    '%s: no choice and the scene gets "as-is" even with "over-main" remembered and a texture switch passed',
    async (_, quiz) => {
      window.localStorage.setItem(PARTS_TEXTURE_STORAGE_KEY, 'over-main');
      const user = userEvent.setup();
      await viewer({ ...detail, ...quiz, areas: [{ ...areas[0]!, letter: 'A' }] } as Partial<ExploreViewerProps>);
      await user.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
      expect(choice()).toBeNull();
      expect(screen.queryByText('Průhledná proti hlavní textuře')).toBeNull();
      expect(sc.modes).toEqual([]);
      // The remembered choice is left alone for the detail.
      expect(window.localStorage.getItem(PARTS_TEXTURE_STORAGE_KEY)).toBe('over-main');
    },
  );
});

describe('#455 without WebGL 2', () => {
  it('the fallback has no "Vzhled" and so no choice', async () => {
    await act(async () => {
      await renderWithI18n(
        <ModelViewer
          models={[{ id: 'm1', url: '/m1.glb' }]}
          activeModelId="m1"
          {...detail}
          detectWebGL2={() => false}
        />,
      );
    });
    expect(screen.queryByRole('button', { name: 'Zobrazit vzhled' })).toBeNull();
    expect(choice()).toBeNull();
    expect(sc.modes).toEqual([]);
  });

  it('a retry after a lost context shows the stored choice again (#720)', async () => {
    localStorage.setItem(PARTS_TEXTURE_STORAGE_KEY, 'over-main');
    await viewer();
    act(() => sc.callbacks!.onPartsAsIs!());
    expect(choice()!.value).toBe('as-is');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    act(() => void document.querySelector('canvas')!.dispatchEvent(new Event('webglcontextlost')));
    await act(() => vi.advanceTimersByTimeAsync(1_100));
    sc.modes.length = 0;
    await userEvent.click(screen.getByRole('button', { name: 'Zkusit znovu' }));
    await act(() => vi.advanceTimersByTimeAsync(20));
    expect(sc.modes).toEqual(['over-main']);
    expect(choice()!.value).toBe('over-main');
    vi.useRealTimers();
  });
});
