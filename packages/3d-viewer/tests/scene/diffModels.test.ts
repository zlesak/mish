import { describe, expect, it } from 'vitest';
import { diffModels, type ModelsState, type ModelStep } from '../../src/scene/diffModels';
import type { ViewerModel } from '../../src/scene/ViewerController';

const model = (id: string, over: Partial<ViewerModel> = {}): ViewerModel => ({
  id,
  url: `/${id}`,
  mainTextureUrl: '/main',
  textures: [{ id: 't1', url: '/t1' }],
  ...over,
});
const a = model('a');
const b = model('b');

const state = (models: ViewerModel[], over: Partial<ModelsState> = {}): ModelsState => ({
  known: new Map(models.map((m) => [m.id, m])),
  shownModelId: 'a',
  shownTextureId: null,
  lit: false,
  cancelled: new Set(),
  ...over,
});
const diff = (from: ModelsState, models: ViewerModel[], activeModelId: string | null = 'a') =>
  diffModels(from, { models, activeModelId });

const want = (modelId: string, textureId: string, url: string, now: boolean): ModelStep => ({
  do: 'want',
  modelId,
  textureId,
  url,
  now,
});
const remove = (modelId: string): ModelStep => ({ do: 'remove', modelId });
const register = (m: ViewerModel): ModelStep => ({ do: 'register', model: m });
const drop = (modelId: string, textureId: string): ModelStep => ({ do: 'dropTexture', modelId, textureId });
const leave: ModelStep = { do: 'leave', modelId: 'a' };
const toMain: ModelStep = { do: 'showMainTexture', modelId: 'a' };
const missing: ModelStep = { do: 'loadMissing', modelId: 'b' };
const all = (m: ViewerModel, now: boolean) => [register(m), want(m.id, '', '/main', now), want(m.id, 't1', '/t1', now)];

const two = model('a', {
  textures: [
    { id: 't1', url: '/t1' },
    { id: 't2', url: '/t2' },
  ],
});
const twoB = { ...two, id: 'b', url: '/b' };
const renamed = model('a', { textures: [{ id: 't9', url: '/t1' }] });
const twice = model('a', {
  textures: [
    { id: 't1', url: '/t1' },
    { id: 't1', url: '/t1b' },
  ],
});
const newMain = model('a', { mainTextureUrl: '/main2' });
const noMain = model('a', { mainTextureUrl: null });
const newArea = model('a', { textures: [{ id: 't1', url: '/t1b' }] });
const noArea = model('a', { textures: [] });

describe('diffModels: the steps', () => {
  it.each<[string, ModelsState, ViewerModel[], string | null, ModelStep[]]>([
    ['nothing changed', state([a]), [a], 'a', []],
    [
      'new models, the active one first in line',
      state([], { shownModelId: null }),
      [a, b],
      'a',
      [...all(a, true), ...all(b, false)],
    ],
    [
      'a model without textures',
      state([], { shownModelId: null }),
      [{ id: 'a', url: '/a' }],
      'a',
      [register({ id: 'a', url: '/a' })],
    ],
    ['a removed model', state([a, b]), [a], 'a', [remove('b')]],
    [
      'another file',
      state([a]),
      [model('a', { url: '/a2' })],
      'a',
      [remove('a'), ...all(model('a', { url: '/a2' }), true)],
    ],
    [
      'another version',
      state([a]),
      [model('a', { version: 2 })],
      'a',
      [remove('a'), ...all(model('a', { version: 2 }), true)],
    ],
    ['a version said to be none', state([a]), [model('a', { version: null })], 'a', []],
    ['another model is chosen', state([a, b]), [a, b], 'b', [leave, missing]],
    ['no model is chosen', state([a]), [a], null, [leave]],
    ['a cancelled model stays cancelled', state([a, b], { cancelled: new Set(['b']) }), [a, b], 'a', []],
    [
      'a switch loads the cancelled one anew',
      state([a, b], { cancelled: new Set(['b']) }),
      [a, b],
      'b',
      [leave, remove('b'), ...all(b, true)],
    ],
    ['a new main file', state([a]), [newMain], 'a', [want('a', '', '/main2', true), toMain]],
    ['a new main file under a highlight', state([a], { lit: true }), [newMain], 'a', [want('a', '', '/main2', true)]],
    [
      'a new main file of another model',
      state([a, b]),
      [a, model('b', { mainTextureUrl: '/main2' })],
      'a',
      [want('b', '', '/main2', false)],
    ],
    [
      'the main texture goes, also under a highlight',
      state([a], { lit: true }),
      [noMain],
      'a',
      [drop('a', ''), toMain],
    ],
    ['a new file of a texture on screen', state([a]), [newArea], 'a', [want('a', 't1', '/t1b', true)]],
    [
      'a new file of a texture of another model',
      state([a, b]),
      [a, model('b', { textures: newArea.textures })],
      'a',
      [drop('b', 't1'), want('b', 't1', '/t1b', false)],
    ],
    [
      'a new file as its model is chosen',
      state([a, b]),
      [a, model('b', { textures: newArea.textures })],
      'b',
      [leave, drop('b', 't1'), want('b', 't1', '/t1b', true), missing],
    ],
    ['a texture goes', state([a]), [noArea], 'a', [drop('a', 't1')]],
    [
      'only the changed one of two textures',
      state([two]),
      [model('a', { textures: [two.textures![0]!, { id: 't2', url: '/t2b' }] })],
      'a',
      [want('a', 't2', '/t2b', true)],
    ],
    [
      'only the changed one of two textures of another model',
      state([a, twoB]),
      [a, { ...twoB, textures: [twoB.textures![0]!, { id: 't2', url: '/t2b' }] }],
      'a',
      [drop('b', 't2'), want('b', 't2', '/t2b', false)],
    ],
    ['a texture added', state([a]), [two], 'a', [want('a', 't2', '/t2', true)]],
    ['a texture under another id', state([a]), [renamed], 'a', [drop('a', 't1'), want('a', 't9', '/t1', true)]],
    ['a list with one id twice, unchanged', state([twice]), [twice], 'a', []],
    [
      'the same id twice is one model',
      state([], { shownModelId: null }),
      [a, a],
      'a',
      [...all(a, true), { do: 'loadMissing', modelId: 'a' }],
    ],
  ])('%s', (_name, from, models, activeModelId, steps) => {
    expect(diff(from, models, activeModelId).steps).toEqual(steps);
  });
});

describe('diffModels: what follows for the selection', () => {
  it.each<[string, ModelsState, ViewerModel[], string | null, ReturnType<typeof diffModels>['active']]>([
    ['the same model', state([a]), [a], 'a', { modelId: 'a', show: false }],
    ['another model', state([a, b]), [a, b], 'b', { modelId: 'b', show: true }],
    ['the shown model added back', state([]), [a], 'a', { modelId: 'a', show: true }],
    ['a new version of the shown model', state([a]), [model('a', { version: 2 })], 'a', { modelId: 'a', show: true }],
    ['another model added beside the shown one', state([a]), [a, b], 'a', { modelId: 'a', show: false }],
    ['no model asked for', state([a]), [a], null, null],
    ['a model that is not there', state([a]), [a], 'x', null],
  ])('%s', (_name, from, models, activeModelId, active) => {
    expect(diff(from, models, activeModelId).active).toEqual(active);
  });

  it.each<[string, Partial<ModelsState>, ViewerModel, string[], string | null]>([
    ['a new main file', { shownTextureId: 't1' }, newMain, [''], null],
    ['a new main file under a highlight', { shownTextureId: 't1', lit: true }, newMain, [''], 't1'],
    ['a new file of the chosen texture', { shownTextureId: 't1' }, newArea, ['t1'], null],
    ['a new file of the chosen texture under a highlight', { shownTextureId: 't1', lit: true }, newArea, ['t1'], 't1'],
    ['a new file of another texture than the chosen one', { shownTextureId: 't9' }, newArea, ['t1'], 't9'],
    ['a texture that goes', { shownTextureId: 't1' }, noArea, [], 't1'],
    [
      'the main file that goes and a new area file, under a highlight',
      { shownTextureId: 't1', lit: true },
      model('a', { mainTextureUrl: null, textures: newArea.textures }),
      ['', 't1'],
      null,
    ],
  ])('%s', (_name, over, next, replaced, shownTextureId) => {
    const plan = diff(state([a], over), [next]);
    expect([...plan.replaced]).toEqual(replaced);
    expect(plan.shownTextureId).toBe(shownTextureId);
  });

  it('nothing is replaced on a model that is not on screen', () => {
    const plan = diff(state([a, b]), [a, model('b', { mainTextureUrl: '/main2', textures: newArea.textures })]);
    expect([...plan.replaced]).toEqual([]);
  });

  it('changes neither the registered models nor what it was given', () => {
    const from = state([a, b]);
    diff(from, [newMain]);
    expect([...from.known]).toEqual([
      ['a', a],
      ['b', b],
    ]);
  });
});
