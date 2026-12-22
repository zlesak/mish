// #570: a model file that arrives as something else is a failed load, and real files load as before. Only the WebGL
// renderer is replaced; scene, loaders and downloads are real.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixture, withoutTexture } from '../glb';
import { renderWithI18n } from '../i18n';
import { fromModelDetail, type ModelDetailInput } from '../../src/adapter/modelDetail';
import { ModelViewer } from '../../src/react/ModelViewer';
import { StageViewer } from '../../src/react/StageViewer';
import { ModelManager } from '../../src/scene/ModelManager';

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
        getSize: vi.fn(),
        dispose: vi.fn(),
        forceContextLoss: vi.fn(),
      }),
    },
  };
});

const reported: unknown[] = [];
const collect = (event: Event) => reported.push((event as CustomEvent).detail);

beforeEach(() => {
  reported.length = 0;
  window.addEventListener('mish:viewer-failure', collect);
  const [realSetTimeout, realClearTimeout] = [setTimeout, clearTimeout];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => realSetTimeout(() => cb(performance.now()), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => realClearTimeout(id));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => window.removeEventListener('mish:viewer-failure', collect));

const encode = (text: string) => new TextEncoder().encode(text);

function serve(body: Uint8Array) {
  const fetch = vi.fn(async () => new Response(body.slice(), { status: 200 }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

/** Fixed pseudo-random bytes (xorshift), so that a failure can be repeated. */
function randomBytes(length: number): Uint8Array {
  let x = 570;
  return Uint8Array.from({ length }, () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x & 0xff;
  });
}

const BROKEN: Array<[string, Uint8Array]> = [
  ['random bytes', randomBytes(20_000)],
  // Random bytes hold lines that read as OBJ points by chance; here one is certain.
  ['random bytes with an OBJ-like line', Uint8Array.from([0x8f, 0x02, 0x0a, ...encode('p \u00ff\n'), 0x9c])],
  ['an empty file', new Uint8Array()],
  [
    'an HTML page',
    // Its style sheet has lines that begin like OBJ statements.
    encode('<!DOCTYPE html>\n<html>\n<style>\np { margin: 0 }\nli { color: red }\n</style>\n<h1>502</h1>\n</html>\n'),
  ],
  ['a text with no statement', encode('# nothing here\n\n')],
  ['an OBJ with no vertex', encode('o empty\ng none\n')],
];

/** What the API says about the file: the name of the upload and, for a converted model, its GLB. */
const DETAILS: Array<[string, ModelDetailInput]> = [
  ['a GLB model', { id: 'm', model: { id: 'f' } }],
  [
    'a GLB model that names its format',
    { id: 'm', model: { id: 'f', name: 'femur.glb' } as { id: string }, viewerFileId: 'g' },
  ],
  ['an OBJ model', { id: 'm', model: { id: 'f' } }],
  ['an OBJ model that names its format', { id: 'm', model: { id: 'f', name: 'femur.obj' } as { id: string } }],
];

async function show(detail: ModelDetailInput = DETAILS[0]![1]) {
  const onModelRendered = vi.fn();
  const onError = vi.fn();
  await renderWithI18n(
    <ModelViewer
      models={[fromModelDetail(detail)!.model]}
      activeModelId="m"
      detectWebGL2={() => true}
      onModelRendered={onModelRendered}
      onError={onError}
    />,
  );
  return { onModelRendered, onError };
}

describe.each(DETAILS)('a broken file of %s (#570)', (_model, detail) => {
  it.each(BROKEN)('%s is a failed load with "try again", reported once', async (_name, body) => {
    const fetch = serve(body);
    const { onModelRendered, onError } = await show(detail);
    const retry = await screen.findByRole('button', { name: 'Zkusit znovu' });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(onError).toHaveBeenCalledOnce();
    expect(onModelRendered).not.toHaveBeenCalled();
    expect(reported).toEqual([{ kind: 'load', errorName: 'Error', status: undefined }]);

    await userEvent.click(retry);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  });
});

/** A GLB of a JSON chunk and, when given, a BIN chunk (its length a multiple of 4). */
function glbOf(json: unknown, bin?: Uint8Array): Uint8Array {
  let text = JSON.stringify(json);
  text += ' '.repeat((4 - (text.length % 4)) % 4);
  const out = new Uint8Array(20 + text.length + (bin ? 8 + bin.length : 0));
  const view = new DataView(out.buffer);
  [0x46546c67, 2, out.length, text.length, 0x4e4f534a].forEach((n, i) => view.setUint32(4 * i, n, true));
  out.set(encode(text), 20);
  if (bin) {
    view.setUint32(20 + text.length, bin.length, true);
    view.setUint32(24 + text.length, 0x004e4942, true);
    out.set(bin, 28 + text.length);
  }
  return out;
}

/** A triangle at 10…11 as the first child, drawn twice: in place and moved by 5 along x. */
function instancedGlb(): Uint8Array {
  const floats = new Float32Array([10, 10, 10, 11, 10, 10, 10, 11, 10, 0, 0, 0, 5, 0, 0]);
  return glbOf(
    {
      asset: { version: '2.0' },
      extensionsUsed: ['EXT_mesh_gpu_instancing'],
      buffers: [{ byteLength: 60 }],
      bufferViews: [
        { buffer: 0, byteLength: 36 },
        { buffer: 0, byteOffset: 36, byteLength: 24 },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [10, 10, 10], max: [11, 11, 10] },
        { bufferView: 1, componentType: 5126, count: 2, type: 'VEC3' },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      nodes: [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 1 } } } }],
      scenes: [{ nodes: [0] }],
      scene: 0,
    },
    new Uint8Array(floats.buffer),
  );
}

const TRIANGLE = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';

describe('real model files load (#570)', () => {
  it.each<[string, Uint8Array]>([
    ['a GLB', new Uint8Array(withoutTexture(fixture('sample_model.glb')))],
    ['a Meshopt GLB', new Uint8Array(withoutTexture(fixture('sample_model_meshopt.glb')))],
    ['an OBJ', encode(TRIANGLE)],
    [
      'an OBJ with a header and materials',
      encode(`\uFEFF\n  # exported\n#\n\nmtllib femur.mtl\no femur\nusemtl bone\n${TRIANGLE}`),
    ],
    ['an OBJ that begins with a keyword with an underscore', encode(`shadow_obj femur.obj\n${TRIANGLE}`)],
    ['an OBJ with Windows line ends', encode(`# exported\r\n${TRIANGLE.replaceAll('\n', '\r\n')}`)],
    ['an OBJ with old Mac line ends', encode(`# exported\r${TRIANGLE.replaceAll('\n', '\r')}`)],
    ['an OBJ of vertices only', encode('v 0 0 0\nv 1 0 0\nv 0 1 0\n')],
    ['an OBJ of points', encode('v 0 0 0\nv 1 0 0\np 1 2\n')],
    ['an OBJ of lines', encode('v 0 0 0\nv 1 0 0\nl 1 2\n')],
    ['an OBJ whose faces have two corners', encode('v 0 0 0\nv 1 0 0\nf 1 2\n')],
    ['a large OBJ', encode('#'.repeat(70_000) + '\n' + '# c\n'.repeat(50_000) + TRIANGLE.repeat(20_000))],
  ])('%s', async (_name, body) => {
    serve(body);
    const { onModelRendered, onError } = await show();
    await waitFor(() => expect(onModelRendered).toHaveBeenCalled(), { timeout: 10_000 });
    expect(onError).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Zkusit znovu' })).toBeNull();
  });

  it('a GLB whose first child is instanced, with the box where the centred geometry is', async () => {
    serve(instancedGlb());
    const manager = new ModelManager(null);
    await manager.loadModel('/api/models/m/files/f', 'm', true, null);
    await manager.showModelById('m', () => undefined, {});
    const box = new THREE.Box3().setFromObject(manager.findModel('m')!.modelLoader!);
    expect([...box.min.toArray(), ...box.max.toArray()]).toEqual([-0.5, -0.5, 0, 5.5, 0.5, 0]);
  });

  it('a good file on "try again", after a broken one', async () => {
    const answers = [new Uint8Array(), encode(TRIANGLE)];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(answers.shift()!.slice(), { status: 200 })),
    );
    const { onModelRendered } = await show();
    await userEvent.click(await screen.findByRole('button', { name: 'Zkusit znovu' }));
    await waitFor(() => expect(onModelRendered).toHaveBeenCalledWith('m'));
    expect(screen.queryByRole('button', { name: 'Zkusit znovu' })).toBeNull();
  });

  it('a GLB without any geometry does not', async () => {
    serve(glbOf({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{}] }));
    const { onModelRendered } = await show();
    await screen.findByRole('button', { name: 'Zkusit znovu' });
    expect(onModelRendered).not.toHaveBeenCalled();
  });
});

describe('the landing stage (#570)', () => {
  it.each(BROKEN)('keeps its poster for %s', async (_name, body) => {
    serve(body);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const onReady = vi.fn();
    const onError = vi.fn();
    await renderWithI18n(
      <StageViewer
        model={{ url: '/landing/stage.glb' }}
        secondsPerTurn={null}
        detectWebGL2={() => true}
        onReady={onReady}
        onError={onError}
      />,
    );
    await waitFor(() => expect(onError).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onReady).not.toHaveBeenCalled();
  });
});
