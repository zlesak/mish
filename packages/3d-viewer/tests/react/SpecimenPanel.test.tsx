// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewerArea } from '../../src/react/areas';
import { ModelViewer, type ModelViewerProps } from '../../src/react/ModelViewer';
import type { AreaPick, SceneCallbacks } from '../../src/scene/types';
import { areaCombobox, chooseArea, chosenOption, rowText } from '../areas';
import { renderWithI18n } from '../i18n';

// #668: one panel "Textura a oblasti" and one row of the selection, the same on the page of a model, in the chapter
// reader and in the quiz.

const scene = vi.hoisted(() => ({ callbacks: null as null | SceneCallbacks, created: 0 }));

vi.mock('../../src/scene/ViewerController', () => ({
  ViewerController: class {
    constructor(callbacks: SceneCallbacks) {
      scene.callbacks = callbacks;
      scene.created += 1;
    }
    init() {
      return Promise.resolve();
    }
    getCameraActions() {
      return { reset: () => undefined };
    }
    sync() {}
    retryHighlight() {
      return false;
    }
    focusSelectedArea() {
      return Promise.resolve(true);
    }
    dispose() {}
  },
}));

/** The window's width as `matchMedia` answers it; `change` tells the listeners. */
function screenOf(initial: number) {
  let width = initial;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      const max = /width < (\d+)rem/.exec(query);
      if (max) return width < Number(max[1]) * 16;
      const min = /width >= (\d+)rem/.exec(query);
      return !!min && width >= Number(min[1]) * 16;
    },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }));
  return (next: number) => act(() => ((width = next), listeners.forEach((listener) => listener())));
}

const textures = [
  { id: null, label: 'Povrch' },
  { id: 'parts', label: 'Části kosti' },
  { id: 'more', label: 'Plochy' },
];
const areas: ViewerArea[] = [
  { textureId: 'parts', color: '#ff0000', label: 'Hlavice', textureName: 'Části kosti' },
  { textureId: 'parts', color: '#00ff00', label: 'Krček', textureName: 'Části kosti' },
  { textureId: 'more', color: '#0000ff', label: 'Chocholík', textureName: 'Plochy' },
];

const viewer = (props: Partial<ModelViewerProps> = {}) => (
  <ModelViewer
    models={[{ id: 'femur', url: '/m.glb', mainTextureUrl: '/main.png' }]}
    activeModelId="femur"
    areas={areas}
    detectWebGL2={() => true}
    {...props}
  />
);
const detail = (props: Partial<ModelViewerProps> = {}) =>
  viewer({ textures, activeTextureId: 'parts', onTextureChange: () => undefined, ...props });
const show = async (ui: ReturnType<typeof viewer>) => {
  const result = await renderWithI18n(ui);
  await waitFor(() => expect(scene.callbacks).not.toBeNull());
  return result;
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = (name: string | RegExp) => userEvent.click(button(name));
const miss = () => act(() => scene.callbacks!.onAreaPicked!({ textureId: 'parts', color: '#123456' } as AreaPick));

beforeEach(() => {
  scene.callbacks = null;
  scene.created = 0;
});

describe('the panel "Textura a oblasti"', () => {
  it('holds the texture field with the numbers of areas and the list, open on a wide screen on a model’s page', async () => {
    await show(detail());
    expect(button('Textura a oblasti').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('combobox', { name: 'Textura modelu' })).toHaveProperty('value', 'Části kosti (2)');
    expect(screen.getByRole('listbox', { name: 'Oblasti modelu' }).textContent).toBe('HlaviceKrček');
    await press('Textura a oblasti');
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('is closed below 64 rem, and in a chapter on any screen', async () => {
    screenOf(900);
    const view = await show(detail());
    expect(button('Textura a oblasti').getAttribute('aria-expanded')).toBe('false');
    view.unmount();
    screenOf(1440);
    await show(viewer({ areaList: 'collapsible' }));
    expect(button('Oblasti modelu').getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('says that the main texture has no named areas, and offers none', async () => {
    await show(detail({ activeTextureId: null }));
    expect(screen.getByText('Tato textura nemá pojmenované oblasti.')).toBeTruthy();
    expect(screen.queryByRole('listbox', { name: 'Oblasti modelu' })).toBeNull();
  });

  it('a model without any area has no such sentence, only the texture field', async () => {
    await show(detail({ areas: [], activeTextureId: null }));
    expect(screen.queryByText('Tato textura nemá pojmenované oblasti.')).toBeNull();
    expect(button('Textura modelu')).toBeTruthy();
  });

  it('says that the selection is seen on the main texture while another one is chosen', async () => {
    const user = userEvent.setup();
    await show(detail());
    const sentence = 'Výběr je vidět na hlavní textuře. Po zrušení se vrátí Části kosti.';
    expect(screen.queryByText(sentence)).toBeNull();
    await chooseArea(user, 'Krček');
    expect(screen.getByText(sentence)).toBeTruthy();
  });

  it('Escape empties the search, then closes the panel, and only then leaves the full screen', async () => {
    const user = userEvent.setup();
    const { container } = await show(detail());
    await press('Celá obrazovka');
    const root = container.querySelector('[data-fullscreen-root]')!;
    expect(root.getAttribute('data-fullscreen')).toBe('fallback');
    await user.type(areaCombobox(), 'kr');
    await user.keyboard('{Escape}');
    expect((areaCombobox() as HTMLInputElement).value).toBe('');
    await user.keyboard('{Escape}');
    expect(button('Textura a oblasti').getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button('Textura a oblasti'));
    expect(root.getAttribute('data-fullscreen')).toBe('fallback');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(root.getAttribute('data-fullscreen')).toBeNull());
  });
});

describe('the row of the selection', () => {
  it('names the area in the scene, with its texture where every texture’s areas are offered', async () => {
    const user = userEvent.setup();
    const { container } = await show(viewer({ areaList: 'collapsible' }));
    await press('Oblasti modelu');
    await chooseArea(user, 'Chocholík');
    expect(rowText()).toBe('Vybraná oblast: Chocholík Plochy');
    expect(container.querySelector('[data-tip-bounds] [data-selection-row]')).not.toBeNull();
  });

  it('says that a click hit no area also beside what stays selected', async () => {
    const user = userEvent.setup();
    await show(detail());
    await chooseArea(user, 'Krček');
    miss();
    expect(rowText()).toBe('Vybraná oblast: Krček Kliknutím vybraná barva neodpovídá žádné oblasti.');
  });

  it('clears the selection, and the focus goes to the search; with the panel closed to its button', async () => {
    const user = userEvent.setup();
    const onAreaSelect = vi.fn();
    await show(detail({ onAreaSelect }));
    await chooseArea(user, 'Krček');
    await press('Zrušit výběr oblasti');
    expect(onAreaSelect).toHaveBeenLastCalledWith(null, undefined);
    expect(rowText()).toBe('');
    expect(chosenOption()).toBeNull();
    expect(document.activeElement).toBe(areaCombobox());

    await chooseArea(user, 'Krček');
    await press('Textura a oblasti');
    await press('Zrušit výběr oblasti');
    expect(document.activeElement).toBe(button('Textura a oblasti'));
  });
});

describe('on a phone', () => {
  it('two buttons below the model; choosing an area closes the panel and the row takes the focus', async () => {
    screenOf(390);
    const user = userEvent.setup();
    await show(detail());
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(button('Textura modelu: Části kosti (2)').getAttribute('aria-expanded')).toBe('false');
    await press('Oblasti modelu · 2');
    await chooseArea(user, 'Krček');
    expect(button('Oblasti modelu · 2').getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(document.activeElement?.hasAttribute('data-selection-row')).toBe(true);
    await press('Textura modelu: Části kosti (2)');
    expect(screen.getByRole('combobox', { name: 'Textura modelu' })).toBeTruthy();
  });

  it('opening "Vzhled" closes the section of the panel, which would share its place', async () => {
    screenOf(390);
    await show(detail());
    await press('Oblasti modelu · 2');
    await press('Zobrazit vzhled');
    expect(button('Oblasti modelu · 2').getAttribute('aria-expanded')).toBe('false');
    expect(button('Skrýt vzhled').getAttribute('aria-expanded')).toBe('true');
  });

  it('the order of the document follows the screen, and the canvas is never made again', async () => {
    const resize = screenOf(1440);
    const { container } = await show(detail({ highlightedArea: areas[0]! }));
    const canvas = screen.getByRole('application');
    const order = () =>
      [...container.querySelector('[data-tip-bounds]')!.querySelectorAll<HTMLElement>('*')].flatMap((element) =>
        element.tagName === 'CANVAS'
          ? ['canvas']
          : element.hasAttribute('data-specimen-panel')
            ? ['panel']
            : element.hasAttribute('data-selection-row')
              ? ['row']
              : element.getAttribute('data-testid') === 'view-cube'
                ? ['cube']
                : element.hasAttribute('data-camera-panel')
                  ? ['controls']
                  : [],
      );
    expect(order()).toEqual(['canvas', 'panel', 'cube', 'row', 'controls']);
    const search = areaCombobox();
    act(() => search.focus());
    resize(390);
    expect(order()).toEqual(['canvas', 'cube', 'row', 'panel', 'controls']);
    resize(1440);
    expect(order()).toEqual(['canvas', 'panel', 'cube', 'row', 'controls']);
    expect(screen.getByRole('application')).toBe(canvas);
    expect(scene.created).toBe(1);
  });
});

describe('a quiz (letters)', () => {
  // What a quiz must never show: names of areas and textures, whatever the host passes.
  const secret = areas.map((area, i) => ({
    ...area,
    label: `KANAREK-${i}`,
    textureName: 'KANAREK-TEXTURA',
    letter: 'ABC'[i],
  }));

  it('the row says the letter only, with no way to clear it, and no panel names anything', async () => {
    const { container } = await show(
      viewer({
        areas: secret,
        areaLabels: 'letters',
        areaList: 'hidden',
        highlightOn: 'shown',
        activeTextureId: 'parts',
        highlightedArea: secret[1]!,
        correctArea: { textureId: 'parts', color: '#ff0000' },
      }),
    );
    miss();
    expect(rowText()).toContain('Vybraná oblast: B');
    expect(screen.queryByRole('button', { name: 'Zrušit výběr oblasti' })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByTestId('specimen-panel')).toBeNull();
    expect(
      within(container.querySelector<HTMLElement>('[data-selection-row]')!).queryByRole('button', {
        name: 'Zaměřit oblast',
      }),
    ).not.toBeNull();
    expect(container.innerHTML).not.toContain('KANAREK');
  });

  it('a list in letters mode has no headings and no numbers after textures', async () => {
    const { container } = await show(
      viewer({
        areas: secret,
        areaLabels: 'letters',
        textures,
        onTextureChange: () => undefined,
        activeTextureId: 'parts',
      }),
    );
    expect(screen.queryByRole('group', { name: 'KANAREK-TEXTURA' })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Textura modelu' })).toHaveProperty('value', 'Části kosti');
    expect(container.innerHTML).not.toContain('KANAREK');
  });
});
