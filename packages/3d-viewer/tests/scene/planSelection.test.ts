import { describe, expect, it } from 'vitest';
import { planSelection, type SelectionState } from '../../src/scene/planSelection';
import type { ViewerModel, ViewerSelection } from '../../src/scene/ViewerController';

const red = { textureId: 't1', color: '#ff0000' };
const blue = { textureId: 't1', color: '#0000ff' };
const green = { textureId: 't2', color: '#00ff00' };
const foreign = { textureId: 'other', color: '#ff0000' };

const textures = [
  { id: 't1', url: '/t1' },
  { id: 't2', url: '/t2' },
];
const main: ViewerModel = { id: 'm', url: '/m', mainTextureUrl: '/main', textures };
const plain: ViewerModel = { id: 'm', url: '/m', textures };
const second: ViewerModel = { id: 'n', url: '/n', textures: [{ id: 'other', url: '/o' }] };

const state = (over: Partial<SelectionState> & { model?: ViewerModel } = {}): SelectionState => ({
  modelId: 'm',
  shown: { activeModelId: 'm', textureId: null, highlight: null, correctArea: null },
  models: new Map([over.model ?? main, second].map((m) => [m.id, m])),
  wasLit: false,
  replaced: new Set(),
  stalled: new Map(),
  ...over,
});
const shown = (over: Partial<ViewerSelection> = {}) => ({
  activeModelId: 'm',
  textureId: null,
  highlight: null,
  correctArea: null,
  ...over,
});
const wish = (over: Partial<ViewerSelection> = {}): ViewerSelection => ({ activeModelId: 'm', ...over });
const draw = (area: typeof red | null, keepView = false) => ({
  do: 'draw',
  textureId: area?.textureId ?? null,
  color: area?.color ?? null,
  keepView,
});
const switchTo = (textureId: string | null) => ({ do: 'switch', textureId });
const lit = (area: Partial<ViewerSelection>, replaced: string[]) => ({
  shown: shown(area),
  wasLit: true,
  replaced: new Set(replaced),
});

describe('planSelection: what is done with the areas and the texture', () => {
  it.each<[string, Parameters<typeof state>[0], ViewerSelection, object | null]>([
    ['nothing asked, nothing shown', {}, wish(), null],
    ['a new area', {}, wish({ highlight: red }), draw(red)],
    ['the same area', { shown: shown({ highlight: red }) }, wish({ highlight: red }), null],
    ['another colour', { shown: shown({ highlight: red }) }, wish({ highlight: blue }), draw(blue)],
    [
      'another texture of the area',
      { shown: shown({ highlight: red }) },
      wish({ highlight: { ...red, textureId: 't2' } }),
      draw({ ...red, textureId: 't2' }),
    ],
    ['the area goes', { shown: shown({ highlight: red }) }, wish(), switchTo(null)],
    ['a new correct area', {}, wish({ correctArea: green }), draw(null)],
    ['another correct area', { shown: shown({ correctArea: red }) }, wish({ correctArea: green }), draw(null)],
    ['the same correct area', { shown: shown({ correctArea: green }) }, wish({ correctArea: green }), null],
    [
      'the area changes beside a correct one',
      { shown: shown({ highlight: red, correctArea: green }) },
      wish({ highlight: blue, correctArea: green }),
      draw(blue),
    ],
    [
      'the area goes, the correct one stays',
      { shown: shown({ highlight: red, correctArea: green }) },
      wish({ correctArea: green }),
      draw(null),
    ],
    [
      'the correct area goes, the area stays',
      { shown: shown({ highlight: red, correctArea: green }) },
      wish({ highlight: red }),
      switchTo(null),
    ],
    ['another texture', {}, wish({ textureId: 't1' }), switchTo('t1')],
    ['back to the main texture', { shown: shown({ textureId: 't1' }) }, wish(), switchTo(null)],
    [
      'another texture beside an area on a main texture',
      { shown: shown({ highlight: red }) },
      wish({ textureId: 't2', highlight: red }),
      switchTo('t2'),
    ],
    [
      'with a main texture the area’s own texture is shown as it is',
      { shown: shown({ highlight: red }) },
      wish({ textureId: 't1', highlight: red }),
      switchTo('t1'),
    ],
    [
      'without a main texture the same area is not drawn again while the look stays',
      { model: plain, shown: shown({ highlight: red }) },
      wish({ highlight: red }),
      null,
    ],
    [
      'without a main texture the area’s own texture draws it again',
      { model: plain, shown: shown({ highlight: red }) },
      wish({ textureId: 't1', highlight: red }),
      draw(red, true),
    ],
    [
      'without a main texture the file’s look draws it again',
      { model: plain, shown: shown({ textureId: 't1', highlight: red }) },
      wish({ highlight: red }),
      draw(red, true),
    ],
    [
      'without a main texture another texture is shown as it is',
      { model: plain, shown: shown({ highlight: red }) },
      wish({ textureId: 't2', highlight: red }),
      switchTo('t2'),
    ],
    [
      'without a main texture a switch with another area flies to it',
      { model: plain, shown: shown({ highlight: red }) },
      wish({ textureId: 't1', highlight: blue }),
      draw(blue),
    ],
    ['a new file of the area’s texture', lit({ highlight: red }, ['t1']), wish({ highlight: red }), draw(red, true)],
    ['a new main file under the area', lit({ highlight: red }, ['']), wish({ highlight: red }), draw(red, true)],
    [
      'a new file of the correct area’s texture',
      lit({ correctArea: green }, ['t2']),
      wish({ correctArea: green }),
      draw(null, true),
    ],
    ['a new file of a texture no area uses', lit({ highlight: red }, ['t2']), wish({ highlight: red }), null],
    ['a new file under no area', lit({}, ['', 't1']), wish(), null],
    [
      'a new file of an area that is not on screen',
      { ...lit({ highlight: red }, ['t1']), wasLit: false },
      wish({ highlight: red }),
      null,
    ],
    ['a new file and another area', lit({ highlight: red }, ['t1']), wish({ highlight: blue }), draw(blue)],
    ['a new file and another correct area', lit({ correctArea: red }, ['t1']), wish({ correctArea: blue }), draw(null)],
    ['an area of another model’s texture', {}, wish({ highlight: foreign, correctArea: foreign }), null],
    [
      'an area of a texture no model declares',
      {},
      wish({ highlight: { ...red, textureId: 'x' } }),
      draw({ ...red, textureId: 'x' }),
    ],
  ])('%s', (_name, over, selection, act) => {
    expect(planSelection(state(over), selection).act).toEqual(act);
  });
});

describe('planSelection: what is taken as shown, and what is asked for again', () => {
  it('takes the asked selection as shown, without areas of another model', () => {
    const plan = planSelection(state(), wish({ textureId: 't1', highlight: red, correctArea: foreign }));
    expect(plan.shown).toEqual(shown({ textureId: 't1', highlight: red }));
  });

  it.each([
    [undefined, 'main'],
    ['shown' as const, 'shown'],
  ])('draws on %s as %s', (highlightOn, expected) => {
    expect(planSelection(state(), wish({ highlightOn })).highlightOn).toBe(expected);
  });

  const stalled = new Map([
    ['', '/main'],
    ['t1', '/t1'],
  ]);
  it.each([
    ['a stalled texture that is chosen', null, 't1', { textureId: 't1', url: '/t1' }],
    ['the stalled main texture that is chosen', 't2', null, { textureId: '', url: '/main' }],
    ['a texture that stays chosen', 't1', 't1', null],
    ['a texture that is not stalled', null, 't2', null],
  ])('asks again for %s', (_name, before, textureId, reload) => {
    const from = state({ stalled, shown: shown({ textureId: before }) });
    expect(planSelection(from, wish({ textureId })).reload).toEqual(reload);
  });
});
