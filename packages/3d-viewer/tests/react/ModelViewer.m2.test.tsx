import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMask } from '../../src/scene/textureMask';
import { ViewerController } from '../../src/scene/ViewerController';
import { fixture, withoutTexture } from '../glb';
import { areaCombobox, chooseArea, chosenOption } from '../areas';
import { renderWithI18n } from '../i18n';
import type { ViewerArea } from '../../src/react/areas';
import { ModelViewer, type ModelViewerHandle } from '../../src/react/ModelViewer';

// M2-6: the viewer over real models – "Model teď není dostupný" (#50), highlighting an area from outside (#48), and a
// Meshopt decoder that cannot load. Only the WebGL renderer is replaced (and, in one test, the decoder loader).

vi.mock('../../src/scene/SceneSetup', async (importOriginal) => {
  const { SceneSetup } = await importOriginal<typeof import('../../src/scene/SceneSetup')>();
  return {
    SceneSetup: {
      ...SceneSetup,
      createRenderer: (canvas: HTMLCanvasElement) => ({
        domElement: canvas,
        render: vi.fn(),
        setSize: vi.fn(),
        setPixelRatio: vi.fn(),
        setAnimationLoop: vi.fn(),
        dispose: vi.fn(),
        forceContextLoss: vi.fn(),
      }),
    },
  };
});

const decoder = vi.hoisted(() => ({ fail: false as false | 'csp' | 'network' }));
vi.mock('../../src/scene/meshopt', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/scene/meshopt')>();
  return {
    ...actual,
    loadMeshoptDecoder: () =>
      decoder.fail === 'csp'
        ? Promise.reject(new Error("WebAssembly.instantiate(): Refused to compile: no 'wasm-unsafe-eval' (CSP)"))
        : decoder.fail === 'network'
          ? Promise.reject(new TypeError('Failed to fetch dynamically imported module'))
          : actual.loadMeshoptDecoder(),
  };
});

const OBJ = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
const areas: ViewerArea[] = [
  { textureId: 'mask', color: '#ff0000', label: 'Hlavice' },
  { textureId: 'mask', color: '#00ff00', label: 'Krček' },
];
const femur = { id: 'femur', url: '/api/models/femur/files/f1' };
const skull = { id: 'skull', url: '/api/models/skull/files/f2' };

/** fetch answering by URL: a status number, or a body. */
function serve(routes: Record<string, number | BodyInit>) {
  const fetchMock = vi.fn(async (url: string) => {
    const route = routes[url];
    if (route === undefined || typeof route === 'number') return new Response('', { status: route ?? 404 });
    return new Response(route instanceof ArrayBuffer ? route.slice(0) : route, { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  decoder.fail = false;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
});

const state = () => document.querySelector('[data-viewer-state]')?.getAttribute('data-viewer-state');

describe('Model teď není dostupný (#50)', () => {
  it('a 404 on the model file is "not available", not a viewer error', { timeout: 15_000 }, async () => {
    serve({ [femur.url]: 404 });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onError = vi.fn();
    const onUnavailable = vi.fn();
    await renderWithI18n(
      <ModelViewer
        models={[femur]}
        activeModelId="femur"
        detectWebGL2={() => true}
        onError={onError}
        onUnavailable={onUnavailable}
      />,
    );

    // Cold start of the first test on a loaded runner can exceed the default 1 s (M3-6): a deadline, not a delay.
    await waitFor(() => expect(state()).toBe('unavailable'), { timeout: 10_000 });
    expect(screen.getAllByText('Model teď není dostupný').length).toBeGreaterThan(0);
    expect(state()).toBe('unavailable');
    expect(screen.queryByText('Model se nepodařilo zobrazit')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Zkusit znovu' })).toBeNull();
    // The callback runs in an effect after the state is rendered; on a slow runner it can lag behind the attribute.
    await waitFor(() => expect(onUnavailable).toHaveBeenCalledWith('femur'), { timeout: 10_000 });
    expect(onError).not.toHaveBeenCalled();
  });

  it('another model shown afterwards clears the state', async () => {
    serve({ [femur.url]: 404, [skull.url]: OBJ });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let show: (id: string) => void = () => undefined;
    function Host() {
      const [active, setActive] = useState('femur');
      show = setActive;
      return <ModelViewer models={[femur, skull]} activeModelId={active} detectWebGL2={() => true} />;
    }
    await renderWithI18n(<Host />);
    await waitFor(() => expect(state()).toBe('unavailable'));
    const canvas = screen.getByRole('application');

    act(() => show('skull'));

    await waitFor(() => expect(document.querySelector('[data-rendered-model="skull"]')).not.toBeNull());
    expect(screen.queryByText('Model teď není dostupný')).toBeNull();
    expect(screen.getByRole('application')).toBe(canvas); // the same scene, not a remount
  });

  it('the active model missing from `models` (left out by listModelsByIds) is not available either', async () => {
    serve({});
    const onUnavailable = vi.fn();
    await renderWithI18n(
      <ModelViewer models={[]} activeModelId="draft" detectWebGL2={() => true} onUnavailable={onUnavailable} />,
    );

    await waitFor(() => expect(state()).toBe('unavailable'));
    expect(screen.getAllByText('Model teď není dostupný').length).toBeGreaterThan(0);
    expect(state()).toBe('unavailable');
    expect(onUnavailable).toHaveBeenCalledWith('draft');
  });

  it('DEVCR F1: a 404 on a texture of another model leaves the active one alone; that model says so when shown', async () => {
    const skullWithStaleMask = { ...skull, textures: [{ id: 'mask', url: '/api/models/skull/files/gone' }] };
    serve({ [femur.url]: OBJ, [skull.url]: OBJ });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onUnavailable = vi.fn();
    const onError = vi.fn();
    let show: (id: string) => void = () => undefined;
    function Host() {
      const [active, setActive] = useState('femur');
      show = setActive;
      return (
        <ModelViewer
          models={[femur, skullWithStaleMask]}
          activeModelId={active}
          detectWebGL2={() => true}
          onUnavailable={onUnavailable}
          onError={onError}
        />
      );
    }
    await renderWithI18n(<Host />);
    await waitFor(() => expect(document.querySelector('[data-rendered-model="femur"]')).not.toBeNull());

    expect(state()).not.toBe('unavailable');
    expect(state()).not.toBe('error');
    expect(screen.queryByText('Model teď není dostupný')).toBeNull();
    expect(onUnavailable).not.toHaveBeenCalled();
    // The textures of a model are asked for only when it is shown.
    expect(logged).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();

    act(() => show('skull'));

    await screen.findByText('Texturu se nepodařilo načíst');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-rendered-model="skull"]')).not.toBeNull();
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it('the state belongs to the failed version: a new version of the model is loaded and shown', async () => {
    const responses: Record<string, number | BodyInit> = { [femur.url]: 404 };
    serve(responses);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let setVersion: (v: number) => void = () => undefined;
    function Host() {
      const [version, set] = useState(1);
      setVersion = set;
      return <ModelViewer models={[{ ...femur, version }]} activeModelId="femur" detectWebGL2={() => true} />;
    }
    await renderWithI18n(<Host />);
    await waitFor(() => expect(state()).toBe('unavailable'));

    responses[femur.url] = OBJ;
    act(() => setVersion(2));

    await waitFor(() => expect(document.querySelector('[data-rendered-model="femur"]')).not.toBeNull());
    expect(state()).not.toBe('unavailable');
  });

  it('DEVCR N2: 410 Gone is "not available" as well', async () => {
    serve({ [femur.url]: 410 });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onError = vi.fn();
    await renderWithI18n(
      <ModelViewer models={[femur]} activeModelId="femur" detectWebGL2={() => true} onError={onError} />,
    );

    await waitFor(() => expect(state()).toBe('unavailable'));
    expect(screen.getAllByText('Model teď není dostupný').length).toBeGreaterThan(0);
    expect(state()).toBe('unavailable');
    expect(onError).not.toHaveBeenCalled();
  });

  it('DEVCR N3: the live region of the state exists before its text, so the change is announced', async () => {
    serve({ [femur.url]: 404 });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await renderWithI18n(<ModelViewer models={[femur]} activeModelId="femur" detectWebGL2={() => true} />);
    const region = await screen.findByTestId('availability-status');
    expect(region.getAttribute('role')).toBe('status');
    const before = region.textContent;

    await waitFor(() => expect(state()).toBe('unavailable'));

    expect(before).toBe('');
    expect(screen.getByTestId('availability-status')).toBe(region);
    expect(region.textContent).toBe('Model teď není dostupný');
    // The visible message is not a second live region (read once).
    expect(
      screen
        .getAllByText('Model teď není dostupný')
        .filter((e) => e.closest('[aria-live="polite"],[aria-live="assertive"]') && e !== region),
    ).toEqual([]);
  });

  it('other HTTP errors stay errors with retry', async () => {
    serve({ [femur.url]: 500 });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await renderWithI18n(<ModelViewer models={[femur]} activeModelId="femur" detectWebGL2={() => true} />);

    expect(await screen.findByText('Model se nepodařilo zobrazit')).toBeTruthy();
    expect(screen.queryByText('Model teď není dostupný')).toBeNull();
  });
});

describe('CI fix: data-viewer-state never claims "idle" while the active model is still to come', () => {
  /** Every value data-viewer-state takes, in order (MutationObserver, from before the first render). */
  function recordStates() {
    const states: string[] = [];
    const observer = new MutationObserver(() => {
      const value = document.querySelector('[data-viewer-state]')?.getAttribute('data-viewer-state');
      if (value && states.at(-1) !== value) states.push(value);
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true });
    return { states, stop: () => observer.disconnect() };
  }

  it('scene ready → loading → error for a broken file, with no idle in between (LoadError story)', async () => {
    // The bytes of the LoadError story: a bare GLB header (magic, version 2, length 12) – parsing fails.
    serve({ [femur.url]: Uint8Array.from([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]).buffer });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const record = recordStates();
    await renderWithI18n(<ModelViewer models={[femur]} activeModelId="femur" detectWebGL2={() => true} />);

    await waitFor(() => expect(state()).toBe('error'));
    record.stop();

    expect(record.states).not.toContain('idle');
    expect(record.states.at(-1)).toBe('error');
  });

  it('… and idle once the model is on screen; idle right away without an active model', async () => {
    serve({ [femur.url]: OBJ });
    const record = recordStates();
    const { unmount } = await renderWithI18n(
      <ModelViewer models={[femur]} activeModelId="femur" detectWebGL2={() => true} />,
    );
    await waitFor(() => expect(document.querySelector('[data-rendered-model="femur"]')).not.toBeNull());
    await waitFor(() => expect(state()).toBe('idle'));
    record.stop();
    expect(record.states.indexOf('idle')).toBe(record.states.length - 1);
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    unmount();

    await renderWithI18n(<ModelViewer models={[femur]} activeModelId={null} detectWebGL2={() => true} />);
    await waitFor(() => expect(state()).toBe('idle'));
  });
});

describe('highlightArea from outside (#48)', () => {
  /** Arguments of every highlight the viewer sends to the scene (the scene itself is not needed here). */
  function recordHighlights() {
    return vi.spyOn(ViewerController.prototype, 'applyMaskToMainTexture').mockResolvedValue(undefined);
  }

  /** What applyMask makes of a 2 × 2 texture whose mask has the two area colours: the pixels a highlight changes. */
  function pixels(color: string) {
    const rgb = (hex: string) => {
      const n = Number.parseInt(hex.slice(1), 16);
      return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
    };
    const main = new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255]);
    const mask = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 0, 0, 0, 0]);
    return Array.from(
      applyMask({ mainData: main.buffer, maskData: mask.buffer, maskColorRgb: rgb(color), width: 2, height: 2 }),
    );
  }

  it('highlights the same pixels as selecting the area in the list, announces it and fires onAreaSelect', async () => {
    serve({ [femur.url]: OBJ });
    const highlights = recordHighlights();
    const onAreaSelect = vi.fn();
    const ref = createRef<ModelViewerHandle>();
    await renderWithI18n(
      <ModelViewer
        ref={ref}
        models={[femur]}
        activeModelId="femur"
        areas={areas}
        onAreaSelect={onAreaSelect}
        detectWebGL2={() => true}
      />,
    );
    await waitFor(() => expect(document.querySelector('[data-rendered-model="femur"]')).not.toBeNull());

    // 1. the area combobox
    const user = userEvent.setup();
    await chooseArea(user, 'Krček');
    await waitFor(() => expect(highlights).toHaveBeenCalledTimes(1));
    const fromList = highlights.mock.calls[0]!;
    await user.click(screen.getByRole('button', { name: 'Zrušit výběr oblasti' })); // deselect
    onAreaSelect.mockClear();

    // 2. a link in the text: a slightly different, upper-case colour of the same area (mask tolerance)
    let applied = false;
    act(() => {
      applied = ref.current!.highlightArea('femur', 'mask', '#00FF03');
    });
    await waitFor(() => expect(highlights).toHaveBeenCalledTimes(2));
    const fromOutside = highlights.mock.calls[1]!;

    expect(applied).toBe(true);
    expect(fromOutside).toEqual(fromList);
    expect(pixels(fromOutside[2]!)).toEqual(pixels(fromList[2]!));
    expect(pixels(fromList[2]!)).not.toEqual(pixels('#000000')); // the highlight changes something
    expect(onAreaSelect).toHaveBeenCalledWith(areas[1], undefined);
    expect(chosenOption()).toBe('Krček');
    expect(screen.getByText('Vybraná oblast: Krček')).toBeTruthy();
  });

  it('waits for the host to show the model of the link, then highlights it', async () => {
    serve({ [femur.url]: OBJ, [skull.url]: OBJ });
    const highlights = recordHighlights();
    const ref = createRef<ModelViewerHandle>();
    let show: (id: string) => void = () => undefined;
    function Host() {
      const [active, setActive] = useState('femur');
      show = setActive;
      return (
        <ModelViewer ref={ref} models={[femur, skull]} activeModelId={active} areas={areas} detectWebGL2={() => true} />
      );
    }
    await renderWithI18n(<Host />);
    await waitFor(() => expect(document.querySelector('[data-rendered-model="femur"]')).not.toBeNull());

    let applied = true;
    act(() => {
      applied = ref.current!.highlightArea('skull', 'mask', '#ff0000');
    });
    expect(applied).toBe(false);
    expect(highlights).not.toHaveBeenCalled();
    act(() => show('skull'));

    await waitFor(() =>
      expect(highlights.mock.calls.map((c) => c.slice(0, 3))).toContainEqual(['skull', 'mask', '#ff0000']),
    );
    expect(await screen.findByText('Vybraná oblast: Hlavice')).toBeTruthy();
  });

  it('DEVCR N4: an unknown texture or colour is a no-op with a warning (false), also when it was waiting', async () => {
    serve({ [femur.url]: OBJ, [skull.url]: OBJ });
    const highlights = recordHighlights();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const onAreaSelect = vi.fn();
    const ref = createRef<ModelViewerHandle>();
    let show: (id: string) => void = () => undefined;
    function Host() {
      const [active, setActive] = useState('femur');
      show = setActive;
      return (
        <ModelViewer
          ref={ref}
          models={[femur, skull]}
          activeModelId={active}
          areas={areas}
          onAreaSelect={onAreaSelect}
          detectWebGL2={() => true}
        />
      );
    }
    await renderWithI18n(<Host />);
    await waitFor(() => expect(document.querySelector('[data-rendered-model="femur"]')).not.toBeNull());

    const results: boolean[] = [];
    act(() => {
      results.push(ref.current!.highlightArea('femur', 'unknown-texture', '#ff0000'));
      results.push(ref.current!.highlightArea('femur', 'mask', '#123456'));
      results.push(ref.current!.highlightArea('skull', 'mask', '#123456')); // waits for skull
    });
    act(() => show('skull'));
    await waitFor(() => expect(document.querySelector('[data-rendered-model="skull"]')).not.toBeNull());

    expect(results).toEqual([false, false, false]);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(String(warn.mock.calls[0]![0])).toContain('highlightArea');
    expect(highlights).not.toHaveBeenCalled();
    expect(onAreaSelect).not.toHaveBeenCalled();
    expect(document.querySelectorAll('[role="option"][aria-selected="true"]')).toHaveLength(0);
  });

  it('works without WebGL 2 too (the list in the fallback)', async () => {
    const ref = createRef<ModelViewerHandle>();
    const onAreaSelect = vi.fn();
    await renderWithI18n(
      <ModelViewer
        ref={ref}
        models={[femur]}
        activeModelId="femur"
        areas={areas}
        onAreaSelect={onAreaSelect}
        detectWebGL2={() => false}
      />,
    );
    await screen.findByRole('combobox', { name: 'Oblasti modelu' });

    act(() => void ref.current!.highlightArea('femur', 'mask', '#FF0000'));

    expect(onAreaSelect).toHaveBeenCalledWith(areas[0]);
    await userEvent.click(areaCombobox());
    expect(chosenOption()).toBe('Hlavice');
  });
});

describe('Meshopt decoder that cannot load', () => {
  it('a CSP block of the decoder ends in the error state, the page stays', async () => {
    decoder.fail = 'csp';
    serve({ [femur.url]: withoutTexture(fixture('sample_model_meshopt.glb')) });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onError = vi.fn();
    await renderWithI18n(
      <>
        <p>Text kapitoly</p>
        <ModelViewer models={[femur]} activeModelId="femur" detectWebGL2={() => true} onError={onError} />
      </>,
    );

    expect(await screen.findByText('Model se nepodařilo zobrazit')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Zkusit znovu' })).toBeTruthy();
    expect(screen.getByText('Text kapitoly')).toBeTruthy();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('CSP') }));
  });

  it('a decoder chunk that failed to download loads on retry and the model is shown', async () => {
    decoder.fail = 'network';
    serve({ [femur.url]: withoutTexture(fixture('sample_model_meshopt.glb')) });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await renderWithI18n(<ModelViewer models={[femur]} activeModelId="femur" detectWebGL2={() => true} />);
    expect(await screen.findByText('Model se nepodařilo zobrazit')).toBeTruthy();

    decoder.fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Zkusit znovu' }));

    await waitFor(() => expect(document.querySelector('[data-rendered-model="femur"]')).not.toBeNull());
  });
});

// #668: the list of areas is in the panel "Textura a oblasti": open from the start on the page of a model, behind its
// button in a chapter (`collapsible`).
describe('the list of areas of the scene', () => {
  it.each([
    [undefined, true],
    ['collapsible' as const, false],
  ])('areaList=%s: open from the start %s', async (areaList, open) => {
    serve({ [femur.url]: OBJ });
    const user = userEvent.setup();
    await renderWithI18n(
      <ModelViewer
        models={[femur]}
        activeModelId="femur"
        areas={areas}
        {...(areaList ? { areaList } : {})}
        detectWebGL2={() => true}
      />,
    );
    await waitFor(() => expect(document.querySelector('[data-rendered-model="femur"]')).not.toBeNull());
    const toggle = screen.getByRole('button', { name: 'Oblasti modelu' });
    expect(toggle.getAttribute('aria-expanded')).toBe(String(open));
    expect(screen.queryByRole('combobox', { name: 'Oblasti modelu' }) !== null).toBe(open);
    await user.click(toggle);
    expect(screen.queryByRole('combobox', { name: 'Oblasti modelu' }) !== null).toBe(!open);
  });
});

describe('showWholeModel (#615: a subchapter without an area)', () => {
  it('clears the selection and takes the camera to the default view', async () => {
    serve({ [femur.url]: OBJ });
    vi.spyOn(ViewerController.prototype, 'applyMaskToMainTexture').mockResolvedValue(undefined);
    const reset = vi.spyOn(ViewerController.prototype, 'viewDefault').mockResolvedValue(undefined);
    const onAreaSelect = vi.fn();
    const ref = createRef<ModelViewerHandle>();
    await renderWithI18n(
      <ModelViewer
        ref={ref}
        models={[femur]}
        activeModelId="femur"
        areas={areas}
        onAreaSelect={onAreaSelect}
        detectWebGL2={() => true}
      />,
    );
    await waitFor(() => expect(document.querySelector('[data-rendered-model="femur"]')).not.toBeNull());
    act(() => void ref.current!.highlightArea('femur', 'mask', areas[0]!.color));
    act(() => void ref.current!.showWholeModel!());
    expect(onAreaSelect).toHaveBeenLastCalledWith(null, undefined);
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('clears the selection without WebGL 2 too', async () => {
    const onAreaSelect = vi.fn();
    const ref = createRef<ModelViewerHandle>();
    await renderWithI18n(
      <ModelViewer
        ref={ref}
        models={[femur]}
        activeModelId="femur"
        areas={areas}
        onAreaSelect={onAreaSelect}
        detectWebGL2={() => false}
      />,
    );
    act(() => void ref.current!.highlightArea('femur', areas[0]!.textureId, areas[0]!.color));
    act(() => void ref.current!.showWholeModel!());
    expect(onAreaSelect).toHaveBeenLastCalledWith(null);
    expect(screen.queryByText(new RegExp(areas[0]!.label!))?.getAttribute('role')).not.toBe('status');
  });
});
