import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AreaPick } from '../../src/scene/types';
import type { ViewerController } from '../../src/scene/ViewerController';
import { chooseArea } from '../areas';
import { renderWithI18n } from '../i18n';
import { ModelViewer, type ModelViewerHandle, type ModelViewerProps } from '../../src/react/ModelViewer';
import { CALLOUTS_STORAGE_KEY } from '../../src/react/AreaCallouts';
import { PARTS_TEXTURE_STORAGE_KEY } from '../../src/react/partsTexture';

// What the viewer asks of its controller, and what it tells its host, in the order it does: the order of the effects
// decides it (#765, #791, #803, #808). A change of a line here is a change of behaviour.

type Callbacks = Required<NonNullable<ConstructorParameters<typeof ViewerController>[0]>>;
const rec = vi.hoisted(() => ({ log: [] as string[], instances: [] as unknown[], retry: false }));

vi.mock('../../src/scene/ViewerController', () => ({
  ViewerController: class {
    constructor(callbacks: unknown) {
      const n = rec.instances.push(callbacks);
      rec.log.push(`#${n} new`);
      const answers: Record<string, () => unknown> = {
        init: () => Promise.resolve(),
        getCameraActions: () => null,
        retryHighlight: () => rec.retry,
        focusSelectedArea: () => Promise.resolve(true),
        takePicture: () => Promise.resolve({ error: 'no-model' }),
        setBackground: () => Promise.resolve(),
        restoreDefaultBackground: () => Promise.resolve(),
        restoreView: () => Promise.resolve(),
        viewDefault: () => Promise.resolve(),
        setPartsTextureMode: () => Promise.resolve(),
        getView: () => ({ position: [1, 2, 3], target: [0, 0, 0] }),
        computeAreaAnchors: () => Promise.resolve([]),
      };
      const call =
        (name: string) =>
        (...args: unknown[]) => {
          rec.log.push(`#${n} ${name}${say(args)}`);
          return answers[name]?.();
        };
      const methods = new Map<string, unknown>();
      return new Proxy(
        {},
        {
          // Not a thenable: React and the test await nothing of the controller itself.
          get: (_target, name: string) => {
            if (name === 'then') return undefined;
            if (!methods.has(name)) methods.set(name, call(name));
            return methods.get(name);
          },
          set: (_target, name: string, value) => {
            rec.log.push(`#${n} ${name} = ${JSON.stringify(value)}`);
            return true;
          },
        },
      );
    }
  },
}));

/** Arguments short enough to read: models by their ids, functions and elements by name. */
const say = (args: unknown[]) =>
  `(${args
    .map((arg) =>
      arg instanceof Element
        ? arg.tagName.toLowerCase()
        : JSON.stringify(arg, (_key, value: unknown) =>
            typeof value === 'function'
              ? 'fn'
              : Array.isArray(value) && value[0] && typeof value[0] === 'object' && 'url' in value[0]
                ? value.map((m: { id: string }) => m.id)
                : value,
          ),
    )
    .join(', ')})`;

/** The callbacks of the scene made last. */
const scene = () => rec.instances.at(-1) as Callbacks;
/** The lines since the last call. */
const taken = () => rec.log.splice(0);
const host =
  (name: string) =>
  (...args: unknown[]) =>
    void rec.log.push(`host ${name}${say(args)}`);

const models = [
  {
    id: 'a',
    url: '/a.glb',
    mainTextureUrl: '/a.png',
    textures: [
      { id: 'parts', url: '/parts.png' },
      { id: 'other', url: '/other.png' },
    ],
  },
  { id: 'b', url: '/b.glb', mainTextureUrl: '/b.png' },
];
const areas = [
  { textureId: 'parts', color: '#ff0000', label: 'Hlavice' },
  { textureId: 'parts', color: '#00ff00', label: 'Krček' },
  { textureId: 'other', color: '#0000ff', label: 'Chocholík' },
];
const textures = [
  { id: null, label: 'Povrch' },
  { id: 'parts', label: 'Části' },
  { id: 'other', label: 'Jiná' },
];

const set = { current: (_next: object) => {} };
const handle = createRef<ModelViewerHandle>();

function Host({ initial }: { initial: object }) {
  const [props, setProps] = useState(initial);
  useEffect(() => {
    set.current = (next) => setProps((previous) => ({ ...previous, ...next }));
  }, []);
  const passed = {
    models,
    activeModelId: 'a',
    areas,
    detectWebGL2: () => true,
    onAreaSelect: host('onAreaSelect'),
    onModelRendered: host('onModelRendered'),
    onUnavailable: host('onUnavailable'),
    onError: (error: Error) => host('onError')(error.message),
    ref: handle,
    ...props,
  } as unknown as ModelViewerProps;
  return <ModelViewer {...passed} />;
}

const update = (next: object) => act(() => set.current(next));
const pick = (color: string): AreaPick => ({ modelId: 'a', textureId: 'parts', color, questionId: null });
const click = (color: string) => act(() => scene().onAreaPicked(pick(color)));
const draw = (modelId: string) => act(() => scene().onModelRendered(modelId));
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const api = () => handle.current!;

async function show(initial: object = {}, strict = false) {
  const result = await renderWithI18n(<Host initial={initial} />, { reactStrictMode: strict });
  await waitFor(() => expect(rec.log.some((line) => line.includes(' sync('))).toBe(true));
  return result;
}

beforeEach(() => {
  window.localStorage.clear();
  rec.log = [];
  rec.instances = [];
  rec.retry = false;
});
afterEach(() => vi.useRealTimers());

const detail = { textures, activeTextureId: 'parts', onTextureChange: host('onTextureChange') };

describe('the calls on the controller, in order', () => {
  it('mount and unmount', async () => {
    const { unmount } = await show();
    expect(taken()).toMatchInlineSnapshot(`
      [
        "#1 new",
        "#1 maskOpacity = 0.5",
        "#1 init(canvas)",
        "#1 getCameraActions()",
        "#1 sync(["a","b"], {"activeModelId":"a","textureId":null,"highlight":null,"correctArea":null})",
      ]
    `);
    unmount();
    expect(taken()).toMatchInlineSnapshot(`
      [
        "#1 dispose()",
      ]
    `);
  });

  it('StrictMode: mount and unmount', async () => {
    const { unmount } = await show(detail, true);
    expect(taken()).toMatchInlineSnapshot(`
      [
        "#1 new",
        "#1 maskOpacity = 0.5",
        "#1 init(canvas)",
        "#1 dispose()",
        "#2 new",
        "#2 maskOpacity = 0.5",
        "#2 init(canvas)",
        "#2 getCameraActions()",
        "#2 sync(["a","b"], {"activeModelId":"a","textureId":"parts","highlight":null,"correctArea":null})",
      ]
    `);
    unmount();
    expect(taken()).toMatchInlineSnapshot(`
      [
        "#2 dispose()",
      ]
    `);
  });

  it('a switch of the model, with a selection and a highlight waiting for it', async () => {
    await show({ modelName: 'Femur' });
    draw('a');
    click('#ff0000');
    taken();
    update({ activeModelId: 'b' });
    expect(taken()).toMatchInlineSnapshot(`
      [
        "host onAreaSelect(null)",
        "#1 sync(["a","b"], {"activeModelId":"b","textureId":null,"highlight":null,"correctArea":null})",
      ]
    `);
    draw('b');
    act(() => void api().highlightArea('a', 'parts', '#00ff00'));
    expect(taken()).toMatchInlineSnapshot(`
      [
        "host onModelRendered("b")",
      ]
    `);
    rec.retry = true;
    update({ activeModelId: 'a' });
    expect(taken()).toMatchInlineSnapshot(`
      [
        "#1 retryHighlight("parts", "#00ff00")",
        "host onAreaSelect({"textureId":"parts","color":"#00ff00","label":"Krček"}, )",
        "#1 sync(["a","b"], {"activeModelId":"a","textureId":null,"highlight":null,"correctArea":null})",
        "#1 sync(["a","b"], {"activeModelId":"a","textureId":null,"highlight":{"textureId":"parts","color":"#00ff00"},"correctArea":null})",
      ]
    `);
    act(() => void api().showWholeModel!());
    await act(async () => void (await api().focusSelectedArea!()));
    await act(async () => void (await api().takePicture!()));
    expect(taken()).toMatchInlineSnapshot(`
      [
        "host onAreaSelect(null, )",
        "#1 viewDefault()",
        "#1 sync(["a","b"], {"activeModelId":"a","textureId":null,"highlight":null,"correctArea":null})",
        "#1 focusSelectedArea()",
        "#1 takePicture()",
      ]
    `);
  });

  it('a highlight from inside (click, list) and from outside (the host, the handle)', async () => {
    await show(detail);
    draw('a');
    taken();
    click('#ff0000');
    click('#123456');
    await chooseArea(userEvent.setup(), 'Krček');
    act(() => void api().highlightArea('a', 'parts', '#ff0000'));
    await press('Zrušit výběr oblasti');
    expect(taken()).toMatchInlineSnapshot(`
      [
        "#1 retryHighlight("parts", "#ff0000")",
        "host onAreaSelect({"textureId":"parts","color":"#ff0000","label":"Hlavice"}, {"modelId":"a","textureId":"parts","color":"#ff0000","questionId":null})",
        "#1 sync(["a","b"], {"activeModelId":"a","textureId":"parts","highlight":{"textureId":"parts","color":"#ff0000"},"correctArea":null})",
        "#1 retryHighlight("parts", "#00ff00")",
        "host onAreaSelect({"textureId":"parts","color":"#00ff00","label":"Krček"}, )",
        "#1 sync(["a","b"], {"activeModelId":"a","textureId":"parts","highlight":{"textureId":"parts","color":"#00ff00"},"correctArea":null})",
        "#1 retryHighlight("parts", "#ff0000")",
        "host onAreaSelect({"textureId":"parts","color":"#ff0000","label":"Hlavice"}, )",
        "#1 sync(["a","b"], {"activeModelId":"a","textureId":"parts","highlight":{"textureId":"parts","color":"#ff0000"},"correctArea":null})",
        "host onAreaSelect(null, )",
        "#1 sync(["a","b"], {"activeModelId":"a","textureId":"parts","highlight":null,"correctArea":null})",
      ]
    `);
    click('#ff0000');
    taken();
    update({ activeTextureId: 'other' });
    expect(taken()).toMatchInlineSnapshot(`
      [
        "host onAreaSelect(null)",
        "#1 sync(["a","b"], {"activeModelId":"a","textureId":"other","highlight":null,"correctArea":null})",
      ]
    `);
    update({ highlightedArea: areas[2] });
    update({ highlightedArea: null });
    update({ correctArea: { textureId: 'parts', color: '#00ff00' } });
    expect(taken()).toMatchInlineSnapshot(`
      [
        "#1 sync(["a","b"], {"activeModelId":"a","textureId":"other","highlight":{"textureId":"other","color":"#0000ff"},"correctArea":null})",
        "#1 sync(["a","b"], {"activeModelId":"a","textureId":"other","highlight":null,"correctArea":null})",
        "#1 sync(["a","b"], {"activeModelId":"a","textureId":"other","highlight":null,"correctArea":{"textureId":"parts","color":"#00ff00"}})",
      ]
    `);
  });

  it('how the areas texture is shown, the opacity and the callouts', async () => {
    window.localStorage.setItem(PARTS_TEXTURE_STORAGE_KEY, 'over-main');
    window.localStorage.setItem(CALLOUTS_STORAGE_KEY, '1');
    await show({ ...detail, areaCallouts: true });
    draw('a');
    click('#ff0000');
    expect(taken()).toMatchInlineSnapshot(`
      [
        "#1 new",
        "#1 maskOpacity = 0.5",
        "#1 init(canvas)",
        "#1 getCameraActions()",
        "#1 setCalloutSelected(null)",
        "#1 setPartsTextureMode("over-main")",
        "#1 sync(["a","b"], {"activeModelId":"a","textureId":"parts","highlight":null,"correctArea":null})",
        "host onModelRendered("a")",
        "#1 computeAreaAnchors("a", "parts", [{"key":"parts|#ff0000","color":"#ff0000"},{"key":"parts|#00ff00","color":"#00ff00"}], {})",
        "#1 retryHighlight("parts", "#ff0000")",
        "host onAreaSelect({"textureId":"parts","color":"#ff0000","label":"Hlavice"}, {"modelId":"a","textureId":"parts","color":"#ff0000","questionId":null})",
        "#1 setCalloutSelected("parts|#ff0000")",
        "#1 sync(["a","b"], {"activeModelId":"a","textureId":"parts","highlight":{"textureId":"parts","color":"#ff0000"},"correctArea":null})",
      ]
    `);
    act(() => scene().onPartsAsIs());
    await press('Zobrazit vzhled');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Textura oblastí' }), 'over-main');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Textura oblastí' }), 'as-is');
    act(() => api().showWholeModel!());
    update({ textures: undefined, onTextureChange: undefined, activeTextureId: undefined });
    expect(taken()).toMatchInlineSnapshot(`
      [
        "#1 setPartsTextureMode("as-is")",
        "#1 setCallouts("a", [], "fn")",
        "#1 setPartsTextureMode("over-main")",
        "#1 setPartsTextureMode("as-is")",
        "host onAreaSelect(null, )",
        "#1 viewDefault()",
        "#1 setCalloutSelected(null)",
        "#1 sync(["a","b"], {"activeModelId":"a","textureId":"parts","highlight":null,"correctArea":null})",
        "#1 clearCallouts()",
        "#1 computeAreaAnchors("a", "parts", [{"key":"parts|#ff0000","color":"#ff0000"},{"key":"parts|#00ff00","color":"#00ff00"}], {})",
        "#1 computeAreaAnchors("a", "other", [{"key":"other|#0000ff","color":"#0000ff"}], {})",
        "#1 sync(["a","b"], {"activeModelId":"a","textureId":null,"highlight":null,"correctArea":null})",
      ]
    `);
  });

  it('a failure of the model and "Zkusit znovu"', async () => {
    await show();
    draw('a');
    click('#ff0000');
    taken();
    act(() => scene().onError(new Error('broken'), { modelId: 'a' }));
    expect(taken()).toMatchInlineSnapshot(`
      [
        "host onError("broken")",
      ]
    `);
    await press('Zkusit znovu');
    await waitFor(() => expect(rec.log.some((line) => line.includes(' sync('))).toBe(true));
    expect(taken()).toMatchInlineSnapshot(`
      [
        "#1 dispose()",
        "#2 new",
        "#2 maskOpacity = 0.5",
        "#2 init(canvas)",
        "#2 getCameraActions()",
        "#2 sync(["a","b"], {"activeModelId":"a","textureId":null,"highlight":{"textureId":"parts","color":"#ff0000"},"correctArea":null})",
      ]
    `);
  });

  it('a lost context and the retry with the camera where it was', async () => {
    await show(detail);
    draw('a');
    click('#ff0000');
    taken();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const canvas = screen.getByRole('application');
    act(() => void canvas.dispatchEvent(new Event('webglcontextlost')));
    await act(() => vi.advanceTimersByTimeAsync(1_100));
    await press('Zkusit znovu');
    await waitFor(() => expect(rec.log.some((line) => line.startsWith('#2 restoreView'))).toBe(true));
    expect(taken()).toMatchInlineSnapshot(`
      [
        "#1 getView()",
        "#1 dispose()",
        "#2 new",
        "#2 maskOpacity = 0.5",
        "#2 init(canvas)",
        "#2 getCameraActions()",
        "#2 sync(["a","b"], {"activeModelId":"a","textureId":"parts","highlight":{"textureId":"parts","color":"#ff0000"},"correctArea":null})",
        "#2 restoreView({"position":[1,2,3],"target":[0,0,0]})",
      ]
    `);
  });

  it('a cancelled load and "Načíst znovu"', async () => {
    await show(detail);
    taken();
    act(() => scene().onBusyChange('show-model'));
    act(() => scene().onProgress(10, 'downloading-model'));
    await press('Zrušit načítání');
    act(() => scene().onBusyChange(null));
    expect(taken()).toMatchInlineSnapshot(`
      [
        "#1 cancelLoading()",
      ]
    `);
    await press('Načíst znovu');
    await waitFor(() => expect(rec.log.some((line) => line.includes(' sync('))).toBe(true));
    expect(taken()).toMatchInlineSnapshot(`
      [
        "#1 dispose()",
        "#2 new",
        "#2 maskOpacity = 0.5",
        "#2 init(canvas)",
        "#2 getCameraActions()",
        "#2 sync(["a","b"], {"activeModelId":"a","textureId":"parts","highlight":null,"correctArea":null})",
      ]
    `);
  });

  it('a quiz: the next question is a new scene', async () => {
    const quiz = {
      mode: 'quiz',
      areas: [{ textureId: 'parts', color: '#ff0000', letter: 'A', quizArea: true }],
      activeTextureId: 'parts',
    };
    await show(quiz);
    draw('a');
    click('#ff0000');
    expect(taken()).toMatchInlineSnapshot(`
      [
        "#1 new",
        "#1 maskOpacity = 0.5",
        "#1 init(canvas)",
        "#1 getCameraActions()",
        "#1 sync(["a","b"], {"activeModelId":"a","textureId":"parts","highlight":null,"correctArea":null,"highlightOn":"shown"})",
        "host onModelRendered("a")",
        "#1 retryHighlight("parts", "#ff0000")",
        "host onAreaSelect({"textureId":"parts","color":"#ff0000","letter":"A","quizArea":true}, {"modelId":"a","textureId":"parts","color":"#ff0000","questionId":null})",
        "#1 sync(["a","b"], {"activeModelId":"a","textureId":"parts","highlight":{"textureId":"parts","color":"#ff0000"},"correctArea":null,"highlightOn":"shown"})",
      ]
    `);
    update({
      activeTextureId: 'other',
      areas: [{ textureId: 'other', color: '#0000ff', letter: 'B', quizArea: true }],
    });
    await waitFor(() => expect(rec.log.some((line) => line.startsWith('#2 sync('))).toBe(true));
    expect(taken()).toMatchInlineSnapshot(`
      [
        "#1 dispose()",
        "#2 new",
        "#2 maskOpacity = 0.5",
        "#2 init(canvas)",
        "#2 getCameraActions()",
        "#2 sync(["a","b"], {"activeModelId":"a","textureId":"other","highlight":null,"correctArea":null,"highlightOn":"shown"})",
      ]
    `);
  });

  it('the opacity and the background, and the scene of a retry that gets them', async () => {
    await show(detail);
    draw('a');
    click('#ff0000');
    await press('Zobrazit vzhled');
    taken();
    fireEvent.change(screen.getByRole('slider'), { target: { value: '80' } });
    const background = screen.getByRole('combobox', { name: 'Pozadí' });
    await userEvent.selectOptions(background, 'color');
    expect(taken()).toMatchInlineSnapshot(`
      [
        "#1 setMaskOpacity(0.19999999999999996, {"modelId":"a","textureId":"parts","color":"#ff0000","label":"Hlavice"})",
        "#1 setBackground({"type":"color","value":"#000000"})",
      ]
    `);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    act(() => void screen.getByRole('application').dispatchEvent(new Event('webglcontextlost')));
    await act(() => vi.advanceTimersByTimeAsync(1_100));
    await press('Zkusit znovu');
    await waitFor(() => expect(rec.log.some((line) => line.startsWith('#2 restoreView'))).toBe(true));
    expect(taken()).toMatchInlineSnapshot(`
      [
        "#1 getView()",
        "#1 dispose()",
        "#2 new",
        "#2 maskOpacity = 0.19999999999999996",
        "#2 init(canvas)",
        "#2 setBackground({"type":"color","value":"#000000"})",
        "#2 getCameraActions()",
        "#2 sync(["a","b"], {"activeModelId":"a","textureId":"parts","highlight":{"textureId":"parts","color":"#ff0000"},"correctArea":null})",
        "#2 restoreView({"position":[1,2,3],"target":[0,0,0]})",
      ]
    `);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Pozadí' }), 'default');
    expect(taken()).toMatchInlineSnapshot(`
      [
        "#2 restoreDefaultBackground()",
      ]
    `);
  });

  it('a model that is not there, and a texture that does not load', async () => {
    await show(detail);
    draw('a');
    taken();
    act(() => scene().onError(new Error('lost'), { modelId: 'a', textureUrl: '/parts.png' }));
    act(() => scene().onTextureLoaded('/parts.png'));
    update({ activeModelId: 'gone' });
    expect(taken()).toMatchInlineSnapshot(`
      [
        "host onError("lost")",
        "host onUnavailable("gone")",
        "#1 sync(["a","b"], {"activeModelId":"gone","textureId":"parts","highlight":null,"correctArea":null})",
      ]
    `);
  });
});
