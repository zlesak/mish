// @vitest-environment jsdom
// The one control of a texture question's correct area: a list with a search beside the scene.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { TextureBody, type TextureBodyProps } from '../../src/editor/TextureBody';
import { loadI18n } from '../render';

/** Whether the stand-in scene has the viewer's row of the selection. */
let row = false;
vi.mock('../../src/editor/TextureScene', () => ({
  default: (props: { areaColor: string; onSelect: (color: string) => void }) => (
    <div data-color={props.areaColor}>
      {row ? <p data-selection-row="">scene-row</p> : null}
      <button type="button" onClick={() => props.onSelect('#00FF00')}>
        scene-green
      </button>
      <button type="button" onClick={() => props.onSelect('#123456')}>
        scene-no-area
      </button>
    </div>
  ),
}));

const model = {
  id: 'm1',
  name: 'Femur',
  state: 'published',
  model: { id: 'f1' },
  otherTextures: [
    {
      id: 't1',
      name: 'Parts',
      textureFileId: 'tf1',
      areas: [
        { areaId: 'a-head', color: '#ff0000', name: 'caput femoris' },
        { areaId: 'a-neck', color: '#00ff00', name: 'Krček' },
      ],
    },
  ],
};

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-editor:${key}`, options);
beforeAll(async () => {
  i18n = await loadI18n();
  await import('../../src/editor/TextureScene');
});

/** The two layouts: what `matchMedia` says and a way to change it. */
let wide = false;
const listeners = new Set<() => void>();
vi.stubGlobal('matchMedia', (query: string) => ({
  get matches() {
    return query === '(width >= 64rem)' && wide;
  },
  addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
  removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
}));
const resize = (to: boolean) =>
  act(() => {
    wide = to;
    for (const listener of listeners) listener();
  });
afterEach(() => {
  cleanup();
  wide = false;
  row = false;
  vi.restoreAllMocks();
});

type Question = TextureBodyProps['question'];
const changes: Question[] = [];

async function show(over: Partial<Question> = {}, props: Partial<TextureBodyProps> = {}, shown = model) {
  changes.length = 0;
  function Host() {
    const [question, setQuestion] = useState({
      type: 'TEXTURE_CLICK',
      modelId: 'm1',
      textureId: 't1',
      areaId: '',
      ...over,
    } as Question);
    return (
      <TextureBody
        question={question}
        pointer="/questions/2"
        messages={new Map()}
        model={{ status: 'ready', model: shown as never }}
        pickedName={undefined}
        sceneOpen
        onChange={(next) => {
          changes.push(next);
          setQuestion(next);
        }}
        onChoose={() => undefined}
        onToggleScene={() => undefined}
        {...props}
      />
    );
  }
  render(
    <I18nextProvider i18n={i18n}>
      <Host />
    </I18nextProvider>,
  );
  if (props.sceneOpen !== false) await screen.findByRole('button', { name: 'scene-green' });
}

const search = () => screen.getByRole('combobox', { name: t('texture.area') });
const list = () => screen.getByRole('listbox', { name: t('texture.area') });
const option = (name: string) => within(list()).getByRole('option', { name });
const chosen = () => within(list()).queryAllByRole('option', { selected: true });

describe('the correct area of a texture question', () => {
  it('has one control: a list beside the scene, no second select', async () => {
    await show();
    expect(screen.getAllByRole('combobox')).toHaveLength(2); // the texture and the search of the areas
    expect(within(list()).getAllByRole('option')).toHaveLength(2);
    expect(search().tagName).toBe('INPUT');
  });

  it('keyboard: the search ignores case and diacritics, arrows and Enter choose, Escape empties it', async () => {
    await show();
    const u = userEvent.setup();
    await u.click(search());
    await u.keyboard('krc');
    expect(within(list()).getAllByRole('option')).toHaveLength(1);
    expect(screen.getByText(t('texture.areaResults', { count: 1 }))).toBeTruthy();
    await u.keyboard('{Enter}');
    expect(changes.map((q) => q.areaId)).toEqual(['a-neck']);
    expect(option('Krček').getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(search());
    await u.keyboard('{Escape}');
    expect((search() as HTMLInputElement).value).toBe('');
    await u.keyboard('{ArrowDown}{Enter}');
    expect(changes.at(-1)?.areaId).toBe('a-head');
  });

  it('a click on the model selects in the list, also one the search left out; a colour of no area does nothing', async () => {
    await show({ areaId: 'a-head' });
    const u = userEvent.setup();
    await u.type(search(), 'caput');
    await u.click(screen.getByRole('button', { name: 'scene-no-area' }));
    expect(changes).toHaveLength(0);
    await u.click(screen.getByRole('button', { name: 'scene-green' }));
    expect(option('Krček').getAttribute('aria-selected')).toBe('true');
    // Again the chosen one: no change.
    await u.click(screen.getByRole('button', { name: 'scene-green' }));
    expect(changes).toHaveLength(1);
  });

  it('opening the question changes nothing', async () => {
    await show({ areaId: 'a-neck' });
    expect(changes).toHaveLength(0);
    expect(document.querySelector('[data-color]')?.getAttribute('data-color')).toBe('#00ff00');
  });

  it('the choice can be cleared, the focus goes to the search', async () => {
    await show({ areaId: 'a-neck' });
    await userEvent.setup().click(screen.getByRole('button', { name: t('texture.areaClear') }));
    expect(changes.map((q) => q.areaId)).toEqual(['']);
    expect(document.activeElement).toBe(search());
  });

  it('without the scene the list chooses and says what is chosen', async () => {
    await show({}, { sceneOpen: false });
    fireEvent.click(option('caput femoris'));
    expect(screen.getByText(t('texture.areaChosen', { name: 'caput femoris' }))).toBeTruthy();
  });

  it('an area the model has no more stays a finding until another is chosen, never replaced by itself', async () => {
    await show({ areaId: 'a-gone' });
    const finding = t('findings.AREA_NOT_FOUND', { question: 3 });
    expect(screen.getByText(finding)).toBeTruthy();
    expect(search().getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(search().getAttribute('aria-describedby')!.split(' ')[0]!)?.textContent).toBe(
      finding,
    );
    expect(chosen()).toHaveLength(0);
    expect(changes).toHaveLength(0);
    fireEvent.click(option('Krček'));
    expect(screen.queryByText(finding)).toBeNull();
  });

  it('a texture the model has no more is the only finding, and no click on a model is offered', async () => {
    await show({ textureId: 't-gone', areaId: 'a-gone' }, { sceneOpen: false });
    expect(screen.getByText(t('findings.TEXTURE_NOT_FOUND', { question: 3 }))).toBeTruthy();
    expect(screen.queryByText(t('findings.AREA_NOT_FOUND', { question: 3 }))).toBeNull();
    expect(screen.queryByText(t('texture.areaHint'))).toBeNull();
    expect(search().getAttribute('aria-invalid')).toBeNull();
    expect(search().getAttribute('aria-describedby')).toBeNull();
    expect(changes).toHaveLength(0);
  });

  it('nothing is judged while the model is not read', async () => {
    await show({ areaId: 'a-neck' }, { model: { status: 'loading' }, sceneOpen: false });
    expect(screen.queryByText(t('findings.AREA_NOT_FOUND', { question: 3 }))).toBeNull();
    expect((search() as HTMLInputElement).disabled).toBe(true);
  });

  it('while the open scene has no row of the selection the list says what is chosen, then only the row does', async () => {
    const said = () => screen.queryByText(t('texture.areaChosen', { name: 'Krček' }));
    await show({ areaId: 'a-neck' });
    expect(said()).toBeTruthy();
    cleanup();
    row = true;
    await show({ areaId: 'a-neck' });
    await waitFor(() => expect(said()).toBeNull());
    // The viewer failed and took its row along.
    act(() => screen.getByText('scene-row').remove());
    await waitFor(() => expect(said()).toBeTruthy());
  });

  it('a click on a colour two areas share keeps the one the key names', async () => {
    const [texture] = model.otherTextures;
    const twin = { areaId: 'a-twin', color: '#00FF00', name: 'Collum' };
    await show(
      { areaId: 'a-twin' },
      {},
      { ...model, otherTextures: [{ ...texture!, areas: [...texture!.areas, twin] }] },
    );
    fireEvent.click(screen.getByRole('button', { name: 'scene-green' }));
    expect(changes).toHaveLength(0);
  });

  it('a list moved by the other layout brings the chosen area into view again', async () => {
    await show({ areaId: 'a-neck' });
    // jsdom lays nothing out: the list is 100 high and the chosen option lies under it.
    const rect = (top: number) => ({ top, bottom: top + 40 }) as DOMRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this.getAttribute('role') === 'listbox' ? ({ top: 0, bottom: 100 } as DOMRect) : rect(300);
    });
    for (const to of [true, false]) {
      list().scrollTop = 0;
      resize(to);
      expect(list().scrollTop).toBe(240);
    }
  });

  it('an emptied search brings the chosen area back into view, a typed one does not move the list to it', async () => {
    await show({ areaId: 'a-neck' });
    // jsdom lays nothing out: the list is 100 high and the chosen option lies under it.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return (this.getAttribute('role') === 'listbox' ? { top: 0, bottom: 100 } : { top: 300, bottom: 340 }) as DOMRect;
    });
    const u = userEvent.setup();
    for (const empty of ['{Escape}', '{Backspace}']) {
      list().scrollTop = 0;
      await u.type(search(), 'k');
      expect(list().scrollTop).toBe(0);
      await u.keyboard(empty);
      expect(list().scrollTop).toBe(240);
    }
  });

  it('the scene comes first when narrow and after the list when wide, and the focus stays', async () => {
    await show();
    // A browser drops the focus of a node that is moved; jsdom keeps it.
    const drop = (moved: Node) => {
      const focused = document.activeElement as HTMLElement | null;
      if (moved.isConnected && moved.contains(focused)) focused!.blur();
    };
    const { insertBefore, appendChild } = Node.prototype;
    vi.spyOn(Node.prototype, 'insertBefore').mockImplementation(function <T extends Node>(
      this: Node,
      node: T,
      before: Node | null,
    ) {
      drop(node);
      return insertBefore.call(this, node, before) as T;
    });
    vi.spyOn(Node.prototype, 'appendChild').mockImplementation(function <T extends Node>(this: Node, node: T) {
      drop(node);
      return appendChild.call(this, node) as T;
    });
    const scene = () => screen.getByRole('region', { name: t('texture.sceneLabel') });
    const sceneFirst = () => !!(scene().compareDocumentPosition(search()) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(sceneFirst()).toBe(true);
    for (const to of [true, false]) {
      for (const focused of [search, () => screen.getByRole('button', { name: 'scene-green' })]) {
        resize(!to);
        const element = focused();
        act(() => element.focus());
        resize(to);
        expect(sceneFirst()).toBe(!to);
        expect(document.activeElement).toBe(element);
      }
    }
  });
});
