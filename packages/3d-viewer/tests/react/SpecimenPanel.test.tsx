// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

/** The size of the stage and the height of its rail, as a browser would report them; `resize` tells the observers. */
function stageOf(initial: { width: number; rail?: number }) {
  let size = { rail: 700, ...initial };
  const observers = new Set<() => void>();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: () => void) {}
      observe() {
        if (observers.has(this.callback)) return;
        observers.add(this.callback);
        queueMicrotask(this.callback);
      }
      unobserve() {}
      disconnect() {
        observers.delete(this.callback);
      }
    },
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-tip-bounds') ? size.width : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, 300, this.hasAttribute('data-scene-overlay') ? size.rail : 0);
  });
  // #808: a report is measured in the next frame.
  return async (next: { width?: number; rail?: number }) => {
    await act(() => {
      size = { ...size, ...next };
      observers.forEach((observer) => observer());
    });
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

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

  it('is open from the start by the width of the stage, not of the window, and closed in a chapter', async () => {
    stageOf({ width: 799 });
    const narrow = await show(detail());
    expect(button('Textura a oblasti').getAttribute('aria-expanded')).toBe('false');
    narrow.unmount();
    stageOf({ width: 800 });
    const wide = await show(detail());
    expect(button('Textura a oblasti').getAttribute('aria-expanded')).toBe('true');
    wide.unmount();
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
  it('clearing the selection beside the open textures never puts the focus into the hidden search', async () => {
    screenOf(390);
    await show(detail());
    act(() => scene.callbacks!.onAreaPicked!({ textureId: 'parts', color: '#ff0000' } as AreaPick));
    await press('Textura modelu: Části kosti (2)');
    await press('Zrušit výběr oblasti');
    expect(rowText()).toBe('');
    expect(document.activeElement).toBe(button('Oblasti modelu · 2'));
  });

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

  it('the row names no texture even where nothing narrows the offer', async () => {
    const { container } = await show(
      viewer({ areas: secret, areaLabels: 'letters', areaList: 'hidden', highlightedArea: secret[2]! }),
    );
    expect(rowText()).toContain('C');
    expect(container.innerHTML).not.toContain('KANAREK');
  });

  it('a list over the areas of two textures has no headings in letters mode', async () => {
    const { container } = await show(viewer({ areas: secret, areaLabels: 'letters', areaList: 'collapsible' }));
    await press('Oblasti modelu');
    expect(screen.getAllByRole('option')).toHaveLength(3);
    expect(within(screen.getByRole('listbox', { name: 'Oblasti modelu' })).queryByRole('group')).toBeNull();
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

/** The list and its panel 100 px high from the top, the search 30 px down, the selected option at 180 px. */
function layOut(list: HTMLElement) {
  const panel = list.closest('[data-panel-content]');
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this === list || this === panel) return new DOMRect(0, 0, 200, 100);
    if (this.hasAttribute('data-area-search') || this.tagName === 'CANVAS') return new DOMRect(0, 30, 200, 44);
    return new DOMRect(0, this.getAttribute('aria-selected') === 'true' ? 180 : 0, 200, 44);
  });
}

/** How far each element was scrolled. */
function scrolls(...elements: Element[]): number[] {
  const tops = elements.map(() => 0);
  elements.forEach((element, i) =>
    Object.defineProperty(element, 'scrollTop', { get: () => tops[i], set: (top: number) => (tops[i] = top) }),
  );
  return tops;
}

const expanded = (name: string | RegExp) => button(name).getAttribute('aria-expanded');
const focusOn = (element: HTMLElement) => act(() => element.focus());

describe('where the rail has no room for the panel and "Vzhled" together', () => {
  it('opening one closes the other', async () => {
    stageOf({ width: 900, rail: 400 });
    await show(detail());
    await waitFor(() => expect(expanded('Textura a oblasti')).toBe('true'));
    await press('Zobrazit vzhled');
    expect(expanded('Textura a oblasti')).toBe('false');
    await press('Textura a oblasti');
    expect(expanded('Zobrazit vzhled')).toBe('false');
    expect(expanded('Textura a oblasti')).toBe('true');
  });

  it('where there is room, both stay; a stage that shrinks closes "Vzhled"', async () => {
    const resize = stageOf({ width: 900, rail: 600 });
    await show(detail());
    await press('Zobrazit vzhled');
    expect(expanded('Textura a oblasti')).toBe('true');
    await resize({ rail: 400 });
    expect(expanded('Textura a oblasti')).toBe('true');
    expect(expanded('Zobrazit vzhled')).toBe('false');
  });

  it('a stage that shrinks under the focus in "Vzhled" closes the panel instead', async () => {
    const resize = stageOf({ width: 900, rail: 600 });
    await show(detail());
    await press('Zobrazit vzhled');
    const slider = screen.getByRole('slider');
    focusOn(slider);
    await resize({ rail: 400 });
    expect(expanded('Textura a oblasti')).toBe('false');
    expect(expanded('Skrýt vzhled')).toBe('true');
    expect(document.activeElement).toBe(slider);
  });

  it('on a phone a section of the panel closes "Vzhled" too', async () => {
    screenOf(390);
    await show(detail());
    await press('Zobrazit vzhled');
    await press('Oblasti modelu · 2');
    expect(expanded('Zobrazit vzhled')).toBe('false');
  });
});

describe('a change of the layout keeps the focus', () => {
  it('both open beside the model, only one stays across the width of a phone', async () => {
    const resize = screenOf(1440);
    await show(detail());
    await press('Zobrazit vzhled');
    focusOn(areaCombobox());
    resize(390);
    expect(expanded('Oblasti modelu · 2')).toBe('true');
    expect(expanded('Zobrazit vzhled')).toBe('false');
  });

  it('a stage that gets too narrow does not close the panel the focus is in', async () => {
    const resize = stageOf({ width: 900 });
    await show(detail());
    await waitFor(() => expect(expanded('Textura a oblasti')).toBe('true'));
    const search = areaCombobox();
    focusOn(search);
    await resize({ width: 700 });
    expect(expanded('Textura a oblasti')).toBe('true');
    expect(document.activeElement).toBe(search);
  });

  it('without the focus in it the panel follows the stage', async () => {
    const resize = stageOf({ width: 900 });
    await show(detail());
    await waitFor(() => expect(expanded('Textura a oblasti')).toBe('true'));
    await resize({ width: 700 });
    expect(expanded('Textura a oblasti')).toBe('false');
  });

  it('across the width of a phone the part with the focus stays open', async () => {
    const resize = screenOf(1440);
    await show(detail());
    const search = areaCombobox();
    focusOn(search);
    resize(390);
    expect(expanded('Oblasti modelu · 2')).toBe('true');
    expect(document.activeElement).toBe(search);
    resize(1440);
    expect(expanded('Textura a oblasti')).toBe('true');
    expect(document.activeElement).toBe(search);
  });

  it('the focus on a button that goes away moves to a button of the panel', async () => {
    const resize = screenOf(1440);
    await show(detail());
    focusOn(button('Textura a oblasti'));
    resize(390);
    expect(document.activeElement).toBe(button(/^Textura modelu:/));
  });

  it('crossing the width of a phone starts again, without the earlier choice', async () => {
    const resize = screenOf(390);
    await show(detail());
    await press('Oblasti modelu · 2');
    act(() => (document.activeElement as HTMLElement).blur());
    resize(1440);
    expect(expanded('Textura a oblasti')).toBe('true');
    await press('Textura a oblasti');
    act(() => (document.activeElement as HTMLElement).blur());
    resize(390);
    expect(expanded('Oblasti modelu · 2')).toBe('false');
    resize(1440);
    expect(expanded('Textura a oblasti')).toBe('true');
  });
});

describe('Escape, the list and the row', () => {
  it('in full screen an Escape from the model closes the panel first, the next one leaves', async () => {
    const user = userEvent.setup();
    const { container } = await show(detail());
    await press('Celá obrazovka');
    const root = container.querySelector('[data-fullscreen-root]')!;
    focusOn(screen.getByRole('application'));
    await user.keyboard('{Escape}');
    expect(expanded('Textura a oblasti')).toBe('false');
    expect(root.getAttribute('data-fullscreen')).toBe('fallback');
    expect(document.activeElement).toBe(screen.getByRole('application'));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(root.getAttribute('data-fullscreen')).toBeNull());
  });

  it('the list scrolls to an area selected from outside', async () => {
    const view = await show(detail());
    const list = screen.getByRole('listbox', { name: 'Oblasti modelu' });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === list) return new DOMRect(0, 0, 200, 100);
      return new DOMRect(0, this.getAttribute('aria-selected') === 'true' ? 180 : 0, 200, 44);
    });
    let scrolled = 0;
    Object.defineProperty(list, 'scrollTop', { get: () => scrolled, set: (top: number) => (scrolled = top) });
    view.update(detail({ highlightedArea: areas[1]! }));
    expect(chosenOption()).toBe('Krček');
    await waitFor(() => expect(list.scrollTop).toBe(124));
  });

  it('a list shown only later scrolls then, and the panel around it is left alone', async () => {
    const observed: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly callback: () => void) {}
        observe(target: Element) {
          if (target.getAttribute('role') === 'listbox') observed.push(this.callback);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    await show(detail({ highlightedArea: areas[1]! }));
    const list = screen.getByRole('listbox', { name: 'Oblasti modelu' });
    const panel = list.closest('[data-panel-content]')!;
    const scrolled = scrolls(list, panel);
    layOut(list);
    // The focus is on the model, not in the search: the panel is not scrolled for it.
    focusOn(screen.getByRole('application'));
    act(() => observed.forEach((report) => report()));
    expect(scrolled).toEqual([124, 0]);
  });

  it('a list that changes its height while the keyboard is on an option does not scroll to the selected one', async () => {
    const user = userEvent.setup();
    const observed: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly callback: () => void) {}
        observe(target: Element) {
          if (target.getAttribute('role') === 'listbox') observed.push(this.callback);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    await show(detail({ highlightedArea: areas[1]! }));
    const list = screen.getByRole('listbox', { name: 'Oblasti modelu' });
    await user.type(areaCombobox(), 'e');
    const scrolled = scrolls(list);
    layOut(list);
    act(() => observed.forEach((report) => report()));
    expect(scrolled).toEqual([0]);
    // With the focus elsewhere (the panel closed and opened again) the selected one is shown.
    focusOn(screen.getByRole('application'));
    act(() => observed.forEach((report) => report()));
    expect(scrolled).toEqual([124]);
  });

  it('an area chosen from the focused search keeps the search in sight', async () => {
    const view = await show(detail());
    const list = screen.getByRole('listbox', { name: 'Oblasti modelu' });
    const panel = list.closest('[data-panel-content]')!;
    const scrolled = scrolls(list, panel);
    // The search lies 30 px under the panel's top: the panel goes no further, though the option is 124 px below it.
    layOut(list);
    focusOn(areaCombobox());
    view.update(detail({ highlightedArea: areas[1]! }));
    await waitFor(() => expect(scrolled).toEqual([124, 30]));
  });

  it('a new set of areas starts with an empty search', async () => {
    const user = userEvent.setup();
    const view = await show(detail());
    await user.type(areaCombobox(), 'kr');
    view.update(detail({ activeTextureId: 'more' }));
    expect((areaCombobox() as HTMLInputElement).value).toBe('');
  });

  it('on the main texture itself nothing is said about returning to it', async () => {
    await show(detail({ activeTextureId: null, highlightedArea: areas[0]! }));
    expect(screen.queryByText(/Po zrušení se vrátí/)).toBeNull();
  });

  it('the row is the same named group from the start; its two buttons stay together', async () => {
    const user = userEvent.setup();
    const { container } = await show(detail());
    const row = container.querySelector<HTMLElement>('[data-selection-row]')!;
    expect(screen.getByRole('group', { name: 'Výběr' })).toBe(row);
    await chooseArea(user, 'Krček');
    expect(screen.getByRole('group', { name: 'Výběr' })).toBe(row);
    expect(button('Zaměřit oblast').closest('[data-row-buttons]')).toBe(
      button('Zrušit výběr oblasti').closest('[data-row-buttons]'),
    );
  });
});
