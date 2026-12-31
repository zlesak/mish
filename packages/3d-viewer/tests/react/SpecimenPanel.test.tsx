// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuizArea, ViewerArea } from '../../src/react/areas';
import { ModelViewer, type ExploreViewerProps, type QuizViewerProps } from '../../src/react/ModelViewer';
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

const viewer = (props: Partial<ExploreViewerProps> = {}) => (
  <ModelViewer
    models={[{ id: 'femur', url: '/m.glb', mainTextureUrl: '/main.png' }]}
    activeModelId="femur"
    areas={areas}
    orientation={{ front: '+z', up: '+y' }}
    detectWebGL2={() => true}
    {...props}
  />
);
const detail = (props: Partial<ExploreViewerProps> = {}) =>
  viewer({ textures, activeTextureId: 'parts', onTextureChange: () => undefined, ...props });
const show = async (ui: ReturnType<typeof viewer>) => {
  const result = await renderWithI18n(ui);
  await waitFor(() => expect(scene.callbacks).not.toBeNull());
  return result;
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = (name: string | RegExp) => userEvent.click(button(name));
/** The one button of the panel; its name says what is chosen. */
const toggle = () => document.querySelector<HTMLButtonElement>('[data-panel-toggle] button')!;
const pressToggle = () => userEvent.click(toggle());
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
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('radio', { name: 'Části kosti (2)' })).toHaveProperty('checked', true);
    expect(screen.getByRole('listbox', { name: 'Oblasti modelu' }).textContent).toBe('HlaviceKrček');
    await pressToggle();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('is open from the start by the width of the stage, not of the window, and closed in a chapter', async () => {
    stageOf({ width: 799 });
    const narrow = await show(detail());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    narrow.unmount();
    stageOf({ width: 800 });
    const wide = await show(detail());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    wide.unmount();
    await show(viewer({ areaList: 'collapsible' }));
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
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
    expect(toggle()).toBeTruthy();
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
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle());
    expect(root.getAttribute('data-fullscreen')).toBe('fallback');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(root.getAttribute('data-fullscreen')).toBeNull());
  });
});

describe('the row of the selection', () => {
  it('names the area in the scene, with its texture where every texture’s areas are offered', async () => {
    const user = userEvent.setup();
    const { container } = await show(viewer({ areaList: 'collapsible' }));
    await pressToggle();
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
    await pressToggle();
    await press('Zrušit výběr oblasti');
    expect(document.activeElement).toBe(toggle());
  });
});

describe('on a phone', () => {
  it('clearing the selection beside the open panel puts the focus into its search', async () => {
    screenOf(390);
    await show(detail());
    act(() => scene.callbacks!.onAreaPicked!({ textureId: 'parts', color: '#ff0000' } as AreaPick));
    await pressToggle();
    await press('Zrušit výběr oblasti');
    expect(rowText()).toBe('');
    expect(document.activeElement).toBe(areaCombobox());
  });

  it('one button below the model; choosing an area closes the panel and the row takes the focus', async () => {
    screenOf(390);
    const user = userEvent.setup();
    await show(detail());
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    await pressToggle();
    await chooseArea(user, 'Krček');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(document.activeElement?.hasAttribute('data-selection-row')).toBe(true);
    await pressToggle();
    expect(screen.getByRole('radio', { name: 'Povrch' })).toBeTruthy();
  });

  it('opening "Vzhled" closes the panel, which would share its place', async () => {
    screenOf(390);
    await show(detail());
    await pressToggle();
    await press('Zobrazit vzhled');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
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
    letter: 'ABC'[i]!,
  })) as unknown as QuizArea[];
  const quiz = (props: Partial<QuizViewerProps>) => (
    <ModelViewer
      mode="quiz"
      models={[{ id: 'femur', url: '/m.glb', mainTextureUrl: '/main.png' }]}
      activeModelId="femur"
      areas={secret}
      detectWebGL2={() => true}
      {...props}
    />
  );

  it('the row says the letter only, with no way to clear it, and no panel names anything', async () => {
    const { container } = await show(
      quiz({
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
    const { container } = await show(quiz({ highlightedArea: secret[2]! }));
    expect(rowText()).toContain('C');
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

const expanded = (name?: string | RegExp) => (name ? button(name) : toggle()).getAttribute('aria-expanded');
const focusOn = (element: HTMLElement) => act(() => element.focus());

describe('where the rail has no room for the panel and "Vzhled" together', () => {
  it('opening one closes the other', async () => {
    stageOf({ width: 900, rail: 400 });
    await show(detail());
    await waitFor(() => expect(expanded()).toBe('true'));
    await press('Zobrazit vzhled');
    expect(expanded()).toBe('false');
    await pressToggle();
    expect(expanded('Zobrazit vzhled')).toBe('false');
    expect(expanded()).toBe('true');
  });

  it('where there is room, both stay; a stage that shrinks under two the person opened closes "Vzhled"', async () => {
    const resize = stageOf({ width: 900, rail: 600 });
    await show(detail());
    await pressToggle();
    await pressToggle();
    await press('Zobrazit vzhled');
    act(() => (document.activeElement as HTMLElement).blur());
    expect(expanded()).toBe('true');
    await resize({ rail: 400 });
    expect(expanded()).toBe('true');
    expect(expanded('Zobrazit vzhled')).toBe('false');
  });

  it('a stage that shrinks under the focus in "Vzhled" closes the panel instead', async () => {
    const resize = stageOf({ width: 900, rail: 600 });
    await show(detail());
    await press('Zobrazit vzhled');
    const slider = screen.getByRole('slider');
    focusOn(slider);
    await resize({ rail: 400 });
    expect(expanded()).toBe('false');
    expect(expanded('Skrýt vzhled')).toBe('true');
    expect(document.activeElement).toBe(slider);
  });

  it('on a phone a section of the panel closes "Vzhled" too', async () => {
    screenOf(390);
    await show(detail());
    await press('Zobrazit vzhled');
    await pressToggle();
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
    expect(expanded()).toBe('true');
    expect(expanded('Zobrazit vzhled')).toBe('false');
  });

  it('a stage that gets too narrow does not close the panel the focus is in', async () => {
    const resize = stageOf({ width: 900 });
    await show(detail());
    await waitFor(() => expect(expanded()).toBe('true'));
    const search = areaCombobox();
    focusOn(search);
    await resize({ width: 700 });
    expect(expanded()).toBe('true');
    expect(document.activeElement).toBe(search);
  });

  it('across the width of a phone the part with the focus stays open', async () => {
    const resize = screenOf(1440);
    await show(detail());
    const search = areaCombobox();
    focusOn(search);
    resize(390);
    expect(expanded()).toBe('true');
    expect(document.activeElement).toBe(search);
    resize(1440);
    expect(expanded()).toBe('true');
    expect(document.activeElement).toBe(search);
  });

  it('the focus on a button that goes away moves to a button of the panel', async () => {
    const resize = screenOf(1440);
    await show(detail());
    focusOn(toggle());
    resize(390);
    expect(document.activeElement).toBe(toggle());
  });
});

// #830: a turned tablet. What the person opened or closed stays so; a panel open by default is decided once.
describe('a turned screen', () => {
  const leaveFocus = () => act(() => (document.activeElement as HTMLElement).blur());

  it('an open panel stays open and a closed one closed, whatever the width of the stage', async () => {
    const resize = stageOf({ width: 900 });
    await show(detail());
    await waitFor(() => expect(expanded()).toBe('true'));
    await resize({ width: 700 });
    expect(expanded()).toBe('true');
    await pressToggle();
    leaveFocus();
    await resize({ width: 900 });
    await resize({ width: 700 });
    expect(expanded()).toBe('false');
  });

  it('a panel closed from the start is not opened by a wider stage', async () => {
    const resize = stageOf({ width: 700 });
    await show(detail());
    await resize({ width: 900 });
    expect(expanded()).toBe('false');
  });

  it('where both no longer fit, the panel open by default goes, "Vzhled" stays, and two turns end where they began', async () => {
    const resize = stageOf({ width: 900, rail: 600 });
    await show(detail());
    await press('Zobrazit vzhled');
    for (const rail of [400, 450, 400]) {
      await resize({ rail });
      expect(expanded()).toBe('false');
      expect(expanded('Skrýt vzhled')).toBe('true');
    }
    await resize({ rail: 600 });
    expect(expanded()).toBe('true');
    expect(expanded('Skrýt vzhled')).toBe('true');
  });

  it('the focus on the button of "Vzhled" keeps it, like the focus in it', async () => {
    const resize = stageOf({ width: 900, rail: 600 });
    await show(detail());
    await pressToggle();
    await pressToggle();
    await press('Zobrazit vzhled');
    await resize({ rail: 400 });
    expect(expanded('Skrýt vzhled')).toBe('true');
    expect(expanded()).toBe('false');
  });

  it('the panel the focus is in stays, "Vzhled" goes and comes back with the room', async () => {
    const resize = stageOf({ width: 900, rail: 600 });
    await show(detail());
    await press('Zobrazit vzhled');
    focusOn(areaCombobox());
    await resize({ rail: 400 });
    expect(expanded('Zobrazit vzhled')).toBe('false');
    expect(expanded()).toBe('true');
    await resize({ rail: 600 });
    expect(expanded('Skrýt vzhled')).toBe('true');
  });

  it.each([
    ['closes what stayed', ['Skrýt vzhled'], 'false', 'false'],
    ['opens what was set aside', ['Textura a oblasti'], 'true', 'false'],
  ])('after the person %s, a turn back opens nothing else', async (_name, presses, panel, appearance) => {
    const resize = stageOf({ width: 900, rail: 600 });
    await show(detail());
    await press('Zobrazit vzhled');
    await resize({ rail: 400 });
    for (const name of presses) await (name === 'Textura a oblasti' ? pressToggle() : press(name));
    leaveFocus();
    await resize({ rail: 600 });
    expect(expanded()).toBe(panel);
    expect(expanded(/(Zobrazit|Skrýt) vzhled/)).toBe(appearance);
  });

  it('a set aside panel the person opens is theirs: a phone shows it too', async () => {
    const media = screenOf(1440);
    const resize = stageOf({ width: 900, rail: 600 });
    await show(detail());
    await press('Zobrazit vzhled');
    await resize({ rail: 400 });
    await pressToggle();
    act(() => (document.activeElement as HTMLElement).blur());
    media(390);
    expect(expanded()).toBe('true');
  });

  it('Escape from the model on the one that stayed forgets the other too', async () => {
    const resize = stageOf({ width: 900, rail: 600 });
    await show(detail());
    await press('Zobrazit vzhled');
    await press('Celá obrazovka');
    focusOn(areaCombobox());
    await resize({ rail: 400 });
    focusOn(screen.getByRole('application'));
    await userEvent.keyboard('{Escape}');
    await resize({ rail: 600 });
    expect(expanded()).toBe('false');
    expect(expanded('Zobrazit vzhled')).toBe('false');
  });

  it('the panel the person opened is the same one as a section below the model, and back', async () => {
    const resize = screenOf(1440);
    await show(detail());
    await pressToggle();
    await pressToggle();
    leaveFocus();
    resize(390);
    expect(expanded()).toBe('true');
    resize(1440);
    expect(expanded()).toBe('true');
  });

  it('a section opened on a phone is the panel beside the model and stays that section', async () => {
    const resize = screenOf(390);
    await show(detail());
    await pressToggle();
    leaveFocus();
    resize(1440);
    expect(expanded()).toBe('true');
    resize(390);
    expect(expanded()).toBe('true');
    await pressToggle();
    leaveFocus();
    resize(1440);
    expect(expanded()).toBe('false');
  });

  it('a panel open by default is not shown on a phone and is there again beside the model', async () => {
    const resize = screenOf(1440);
    await show(detail());
    resize(390);
    expect(expanded()).toBe('false');
    resize(1440);
    expect(expanded()).toBe('true');
  });

  it('a page first shown on a phone does not open the panel when turned', async () => {
    const resize = screenOf(390);
    await show(detail());
    resize(1440);
    expect(expanded()).toBe('false');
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
    expect(expanded()).toBe('false');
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
    // This stage is never measured: the person opens the panel.
    await pressToggle();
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
    // This stage is never measured: the person opens the panel.
    await pressToggle();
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

  it.each([
    ['scrolled away from the selected area', areas[1]],
    ['with nothing selected', null],
  ])('a list %s stays where it was through changes of its height and hiding', async (_, selected) => {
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
    await show(detail({ highlightedArea: selected }));
    await pressToggle();
    const list = screen.getByRole('listbox', { name: 'Oblasti modelu' });
    let height = 100;
    Object.defineProperty(list, 'clientHeight', { get: () => height });
    const scrolled = scrolls(list);
    layOut(list);
    const report = () => act(() => observed.forEach((callback) => callback()));
    fireEvent.wheel(list);
    scrolled[0] = 500;
    fireEvent.scroll(list);
    report();
    expect(scrolled).toEqual([500]);
    // Hidden, the browser forgets where it was.
    height = 0;
    scrolled[0] = 0;
    report();
    height = 100;
    report();
    expect(scrolled).toEqual([500]);
  });

  /** A shown list of 100 px with the selected area 80 px under its view; `report` tells of a change of size. */
  async function measuredList(ui = detail({ highlightedArea: areas[1]! })) {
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
    const view = await show(ui);
    await pressToggle();
    const list = screen.getByRole('listbox', { name: 'Oblasti modelu' });
    let height = 100;
    Object.defineProperty(list, 'clientHeight', { get: () => height });
    const scrolled = scrolls(list);
    layOut(list);
    const report = () => act(() => observed.forEach((callback) => callback()));
    const hideAndShow = () => {
      height = 0;
      scrolled[0] = 0;
      report();
      height = 100;
      report();
    };
    return { ...view, list, scrolled, report, hideAndShow };
  }

  it('a list a search has shortened has not been scrolled by the person: the selected area comes back', async () => {
    const user = userEvent.setup();
    const { list, scrolled, report } = await measuredList();
    // The person's last scroll left the selected area in view.
    const option = list.querySelector<HTMLElement>('[aria-selected="true"]')!;
    vi.spyOn(option, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 44));
    fireEvent.wheel(list);
    scrolled[0] = 300;
    fireEvent.scroll(list);
    await user.type(areaCombobox(), 'kr');
    // The browser scrolls a list that got shorter than where it stood.
    scrolled[0] = 0;
    fireEvent.scroll(list);
    await user.keyboard('{Escape}');
    focusOn(screen.getByRole('application'));
    report();
    expect(scrolled[0]).toBe(300);
  });

  it('where the arrow keys took the list is where the person left it', async () => {
    const user = userEvent.setup();
    const { list, scrolled, hideAndShow } = await measuredList();
    act(() => areaCombobox().focus());
    await user.keyboard('{ArrowDown}');
    scrolled[0] = 500;
    fireEvent.scroll(list);
    focusOn(screen.getByRole('application'));
    hideAndShow();
    expect(scrolled[0]).toBe(500);
  });

  it('the place in the list of one texture is not kept for the areas of another', async () => {
    const { list, scrolled, report, update } = await measuredList(detail());
    fireEvent.wheel(list);
    scrolled[0] = 500;
    fireEvent.scroll(list);
    update(detail({ activeTextureId: 'more' }));
    await waitFor(() => expect(list.textContent).toBe('Chocholík'));
    scrolled[0] = 0;
    report();
    expect(scrolled[0]).toBe(0);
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

describe('what only the layout or the panel itself does is no choice of the person', () => {
  const leaveFocus = () => act(() => (document.activeElement as HTMLElement).blur());

  it('across a turn and back a phone gets the focus on the button it came from', async () => {
    const resize = screenOf(390);
    await show(detail());
    await pressToggle();
    resize(1440);
    expect(document.activeElement).toBe(toggle());
    resize(390);
    expect(document.activeElement).toBe(toggle());
  });

  it('a button of a closed section gets the focus back too', async () => {
    const resize = screenOf(390);
    await show(detail());
    await pressToggle();
    await pressToggle();
    resize(1440);
    resize(390);
    expect(document.activeElement).toBe(toggle());
  });

  it.each([
    [900, 'true'],
    [700, 'false'],
  ])('a scene hidden at first decides the start when it is shown, %i px wide', async (width, open) => {
    const resize = stageOf({ width: 0 });
    await show(detail());
    await resize({ width });
    expect(expanded()).toBe(open);
  });

  /** "Vzhled" has the focus as the stage shrinks, so the panel the person opened is set aside; then the focus goes. */
  async function asidePanel() {
    const resize = stageOf({ width: 900, rail: 600 });
    await show(detail());
    await pressToggle();
    await pressToggle();
    await press('Zobrazit vzhled');
    focusOn(screen.getByRole('slider'));
    await resize({ rail: 400 });
    expect(expanded()).toBe('false');
    leaveFocus();
    return resize;
  }

  it.each([
    ['another report of the same little room', 400],
    ['the scene hidden and shown again', 0],
  ])('the one set aside stays the same one after %s', async (_, rail) => {
    const resize = await asidePanel();
    await resize({ rail });
    await resize({ rail: 390 });
    expect(expanded()).toBe('false');
    expect(expanded('Skrýt vzhled')).toBe('true');
  });

  it('the set aside panel the person presses shows at once', async () => {
    await asidePanel();
    await pressToggle();
    expect(expanded()).toBe('true');
    expect(expanded('Zobrazit vzhled')).toBe('false');
  });

  it('an Escape from the model is not taken by a set aside panel: the full screen ends', async () => {
    const resize = stageOf({ width: 900, rail: 600 });
    const { container } = await show(detail());
    await press('Zobrazit vzhled');
    await press('Celá obrazovka');
    focusOn(screen.getByRole('slider'));
    await resize({ rail: 400 });
    expect(expanded()).toBe('false');
    focusOn(screen.getByRole('application'));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(container.querySelector('[data-fullscreen-root][data-fullscreen]')).toBeNull());
  });

  it('Escape in the panel is the person closing it: the one set aside stays closed', async () => {
    const resize = stageOf({ width: 900, rail: 600 });
    await show(detail());
    await press('Zobrazit vzhled');
    focusOn(areaCombobox());
    await resize({ rail: 400 });
    await userEvent.keyboard('{Escape}');
    await resize({ rail: 600 });
    expect(expanded()).toBe('false');
    expect(expanded('Zobrazit vzhled')).toBe('false');
  });

  it('a phone shows no section of a panel set aside for "Vzhled"', async () => {
    const media = screenOf(1440);
    await show(detail());
    await pressToggle();
    await pressToggle();
    await press('Zobrazit vzhled');
    focusOn(screen.getByRole('slider'));
    media(390);
    expect(expanded()).toBe('false');
    expect(expanded('Skrýt vzhled')).toBe('true');
  });

  it('a section closed by picking an area on a phone is still open beside the model, and "Vzhled" still wanted', async () => {
    const user = userEvent.setup();
    const media = screenOf(1440);
    const resize = stageOf({ width: 900, rail: 600 });
    await show(detail());
    await press('Zobrazit vzhled');
    await pressToggle();
    await pressToggle();
    focusOn(areaCombobox());
    media(390);
    await chooseArea(user, 'Krček');
    // The row of the selection got its text, so a browser reports the size again: the panel has closed, there is room.
    await resize({});
    expect(expanded()).toBe('false');
    expect(expanded('Skrýt vzhled')).toBe('true');
    media(1440);
    expect(expanded()).toBe('true');
    expect(expanded('Skrýt vzhled')).toBe('true');
  });
});

describe('a panel that closed itself on a phone', () => {
  it('does not take the place of "Vzhled" there, also after a turn and back', async () => {
    const user = userEvent.setup();
    const media = screenOf(390);
    const resize = stageOf({ width: 390, rail: 300 });
    await show(detail());
    await pressToggle();
    await chooseArea(user, 'Krček');
    await press('Zobrazit vzhled');
    act(() => (document.activeElement as HTMLElement).blur());
    media(844);
    await resize({ width: 844 });
    // Where only one of them fits, the one the person sees on the phone stays.
    expect(expanded('Skrýt vzhled')).toBe('true');
    expect(expanded()).toBe('false');
    media(390);
    await resize({ width: 390 });
    expect(expanded('Skrýt vzhled')).toBe('true');
  });
});

describe('the one button of the panel', () => {
  const name = () => toggle().getAttribute('aria-label');
  const text = () => toggle().textContent;
  const choose = (color: string) =>
    act(() => scene.callbacks!.onAreaPicked!({ textureId: 'parts', color } as AreaPick));

  it('says the texture, then the chosen area with its colour; what it is for is in its name only', async () => {
    await show(detail());
    expect(document.querySelectorAll('[data-panel-toggle]')).toHaveLength(1);
    expect(text()).toBe('Části kosti');
    expect(name()).toBe('Části kosti, Textura a oblasti');
    choose('#00ff00');
    expect(text()).toBe('Krček');
    expect(name()).toBe('Krček, Textura a oblasti');
    expect(toggle().querySelector<HTMLElement>('[aria-hidden="true"]')!.style.backgroundColor).toBe('rgb(0, 255, 0)');
  });

  it('without a texture switch it says what it opens until an area is chosen', async () => {
    await show(viewer());
    expect(text()).toBe('Oblasti modelu');
    expect(name()).toBe('Oblasti modelu');
    choose('#ff0000');
    expect(text()).toBe('Hlavice');
    expect(name()).toBe('Hlavice, Oblasti modelu');
  });

  it('a model with textures and no areas has textures only; with neither it has no button', async () => {
    const { rerender } = await show(detail({ areas: [], activeTextureId: null }));
    expect(name()).toBe('Povrch, Textura modelu');
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.queryByRole('combobox')).toBeNull();
    rerender(viewer({ areas: [] }));
    expect(document.querySelector('[data-panel-toggle]')).toBeNull();
  });

  it('a texture is chosen in one step, and on a phone the panel stays open', async () => {
    screenOf(390);
    const onTextureChange = vi.fn();
    await show(detail({ onTextureChange }));
    await pressToggle();
    await userEvent.click(screen.getByRole('radio', { name: 'Plochy (1)' }));
    expect(onTextureChange).toHaveBeenCalledWith('more');
    expect(expanded()).toBe('true');
  });

  it('has a search among many textures, and the first Escape empties it', async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ id: `t${i}`, label: `Vrstva ${i}` }));
    await show(detail({ textures: many, areas: [], activeTextureId: 't0' }));
    const search = screen.getByRole('searchbox', { name: 'Hledat texturu…' });
    await userEvent.type(search, 'va 3');
    expect(screen.getAllByRole('radio')).toHaveLength(1);
    await userEvent.keyboard('{Escape}');
    expect(screen.getAllByRole('radio')).toHaveLength(8);
    expect(expanded()).toBe('true');
    await userEvent.keyboard('{Escape}');
    expect(expanded()).toBe('false');
    expect(document.activeElement).toBe(toggle());
  });
});
