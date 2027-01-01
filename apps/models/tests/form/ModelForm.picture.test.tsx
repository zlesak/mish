// @vitest-environment jsdom
// The model's picture in the form (#674): made without being asked, never in the way of a save, a view of one's own
// only with the save. The viewer is a stand-in that says what it was asked to draw and can fail.
import { act, cleanup, configure, fireEvent, getConfig, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useEffectEvent, useImperativeHandle, type Ref } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { showToast } from '@mish/ui/toast';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, shellQueryClient } from '../render';

vi.mock('@mish/api-client', async (original) => {
  const actual = await original<typeof import('@mish/api-client')>();
  let n = 0;
  return {
    ...actual,
    uploadFile: vi.fn(async ({ fileName }: { fileName: string }) => ({
      id: `chk-${fileName}-${++n}`,
      kind: 'file-check',
      state: 'running',
      created: 'x',
    })),
    followOperation: vi.fn(async (id: string) => ({
      reason: 'finished',
      operation: {
        id,
        kind: id.startsWith('chk') ? 'file-check' : 'model-processing',
        state: 'succeeded',
        created: 'x',
        result: { uploadId: `u-${id.replace(/^chk-/, '').replace(/-\d+$/, '')}` },
        resource: { type: 'model', id: 'm9' },
      },
    })),
  };
});

// #234: the toast queue loads on the first toast; a notice is judged by the call.
vi.mock('@mish/ui/toast', async (original) => ({
  ...(await original<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));

interface Drawn {
  url: string;
  mainTextureUrl: string | null;
}
const scene = vi.hoisted(() => ({
  mounted: 0,
  most: 0,
  taken: [] as { view: unknown; model: unknown }[],
  opened: [] as unknown[],
  take: null as null | ((view: unknown) => Promise<unknown>),
}));
vi.mock('@mish/3d-viewer', async (original) => ({
  ...(await original<typeof import('@mish/3d-viewer')>()),
  ModelViewer: (props: {
    ref?: Ref<unknown>;
    models: Drawn[];
    activeModelId: string;
    onModelRendered?: (id: string) => void;
  }) => {
    const model = props.models[0]!;
    useImperativeHandle(props.ref, () => ({
      showView: (own: unknown) => void scene.opened.push(own),
      takePicture: ({ view = null }: { view?: unknown }) => {
        scene.taken.push({ view, model });
        if (scene.take) return scene.take(view);
        const own = view === 'shown' ? { position: [1, 2, 3], target: [0, 0, 0] } : view;
        const picture = new Blob([`picture ${scene.taken.length}`], { type: 'image/webp' });
        return Promise.resolve({ picture, view: own, files: {} });
      },
    }));
    const { onModelRendered, activeModelId } = props;
    useEffect(() => {
      scene.mounted += 1;
      scene.most = Math.max(scene.most, scene.mounted);
      return () => void (scene.mounted -= 1);
    }, []);
    const rendered = useEffectEvent(() => onModelRendered?.(activeModelId));
    useEffect(() => rendered(), [model.url, model.mainTextureUrl]);
    return (
      <div data-testid="viewer">
        <canvas tabIndex={0} />
      </div>
    );
  },
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  });
const problem = (status: number, code: string, errors?: unknown[]) => () =>
  json({ type: 'x', title: code, status, code, ...(errors ? { errors } : {}) }, status);
const stored = {
  // MOD-052: with the origin said, publishing asks only about the warnings a test is about.
  origin: { author: 'Jan Novák', source: null, license: 'CC0 1.0' },
  id: 'm9',
  name: 'Femur',
  state: 'draft',
  processingState: 'ready',
  ownerId: 'alice-sub',
  version: 3,
  model: {
    id: 's-obj',
    name: 'femur.obj',
    senseType: 'MODEL',
    size: 4096,
    relatedFiles: [
      { id: 's-main', name: 'Povrch', senseType: 'MAIN_TEXTURE', size: 2048, relatedFiles: [] },
      {
        id: 's-parts1',
        name: 'femur.1001-parts1',
        senseType: 'OTHER_TEXTURE',
        size: 1024,
        relatedFiles: [{ id: 's-csv1', name: 'femur.1001-parts1.csv', senseType: 'CSV_FILE', size: 40 }],
      },
    ],
  },
  mainTexture: { id: 's-main', name: 'Povrch', textureFileId: 's-main' },
  otherTextures: [
    {
      id: 's-parts1',
      name: 'femur.1001-parts1',
      textureFileId: 's-parts1',
      fileName: 'oblasti.png',
      csvContent: '#ff0000;Hlavice\n#00ff00;Krček\n',
    },
  ],
};

/** Bytes that are not text. */
const WEBP = Uint8Array.from({ length: 256 }, (_, i) => i);
const drawnBlobs: Blob[] = [];
/** The text on the page, not the one said to a screen reader. */
const outside = { ignore: 'script, style, [aria-live="polite"]' };
const view = { position: [4, 5, 6], target: [0, 0, 0] };
let server: Record<string, unknown>;
let answers: Record<string, (body: Record<string, unknown>) => Response>;
let bodies: { line: string; body: Record<string, never> }[];
let uploads = 0;
const processing = {
  id: 'proc',
  kind: 'model-processing',
  state: 'succeeded',
  created: 'x',
  resource: { type: 'model', id: 'm9' },
};
const api = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const line = `${init?.method ?? 'GET'} ${url.pathname}`;
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
  bodies.push({ line, body: body as Record<string, never> });
  const answer = answers[line];
  if (answer) return answer(body);
  if (line === 'POST /api/models/pictures') return json({ pictureId: `p${++uploads}` }, 201);
  if (line === 'POST /api/models' || line === 'PUT /api/models/m9') return json(processing, 202);
  if (line === 'GET /api/models/m9') return json(server);
  if (line.startsWith('GET /api/models/m9/pictures/'))
    return new Response(WEBP, { headers: { 'Content-Type': 'image/webp' } });
  if (line.endsWith('/impact')) return json({ quizzes: [], chapters: [], relinked: [], removed: [], added: [] });
  return json({ type: 'x', title: 'x', status: 404, code: 'NOT_FOUND' }, 404);
});
const lines = () => bodies.map((b) => b.line);
const sent = (line: string) => bodies.filter((b) => b.line === line).map((b) => b.body);

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', api);
  vi.stubGlobal(
    'URL',
    Object.assign(URL, {
      createObjectURL: (b: Blob) => {
        // As the browser: nothing but a Blob (the one of fetch is not jsdom's).
        if (Object.prototype.toString.call(b) !== '[object Blob]' && !(b instanceof Blob))
          throw new TypeError("Failed to execute 'createObjectURL' on 'URL': Overload resolution failed.");
        drawnBlobs.push(b);
        return `blob:test/${(b as File).name ?? b.size}`;
      },
      revokeObjectURL: () => undefined,
    }),
  );
  HTMLCanvasElement.prototype.getContext = ((kind: string) =>
    kind === 'webgl2' && webgl ? { getExtension: () => null } : null) as never;
  vi.stubGlobal('WebGL2RenderingContext', class {});
  const previous = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: 30_000 });
  try {
    await Promise.all([
      import('@mish/ui/dialog'),
      import('../../src/form/ModelForm'),
      import('../../src/form/PictureScene'),
    ]);
  } finally {
    configure({ asyncUtilTimeout: previous });
  }
}, 60_000);
let webgl = true;
beforeEach(() => {
  server = stored;
  answers = {};
  bodies = [];
  uploads = 0;
  drawnBlobs.length = 0;
  webgl = true;
  scene.taken = [];
  scene.take = null;
  scene.opened = [];
  scene.most = 0;
  vi.mocked(showToast).mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`models:${key}`, values);
const JPEG = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0, 64, 0, 64, 0x01, 0x01, 0x11, 0x00,
  0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x12, 0xff, 0xd9,
]);
const jpg = (name: string) => new File([JPEG], name, { type: 'image/jpeg' });
const obj = () => new File(['v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nf 1/1 2/1 3/1\n'], 'femur.obj');
const fileInput = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
const button = (key: string) => screen.findByRole('button', { name: t(key) });
const said = (key: string) => screen.findByText(t(key), { selector: '[data-picture-state]' });
const draft = () => button('form.saveDraft');
const save = () => button('form.saveDraft');

async function newModel() {
  const user = userEvent.setup();
  render(remote(i18n, '/models/new'));
  await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'Femur');
  await user.upload(fileInput(), [obj(), jpg('femur.jpg')]);
  return user;
}
async function edit(more: Record<string, unknown> = {}) {
  server = { ...stored, ...more };
  const user = userEvent.setup();
  // The shell's retries: a refused read is not asked for again.
  render(remote(i18n, '/models/m9/edit', shellQueryClient()));
  await screen.findByRole('textbox', { name: t('form.name') });
  return user;
}
const rename = async (user: ReturnType<typeof userEvent.setup>) =>
  user.type(screen.getByRole('textbox', { name: t('form.name') }), ' 2');

describe('the picture of a new model', () => {
  it('is made by itself once the files are checked, and goes with the create', async () => {
    const user = await newModel();
    await said('form.picture.automatic');
    expect(screen.getByText(t('form.picture.saveWith'), { selector: 'p:not([aria-live])' })).toBeDefined();
    expect(scene.taken).toEqual([{ view: null, model: expect.objectContaining({ version: 0 }) }]);
    // The viewer off screen is gone once it has drawn.
    await waitFor(() => expect(scene.mounted).toBe(0));
    expect(lines()).not.toContain('POST /api/models/pictures');
    await user.click(await draft());
    await waitFor(() => expect(sent('POST /api/models')).toHaveLength(1));
    expect(sent('POST /api/models')[0]).toMatchObject({ picture: { pictureId: 'p1', view: null } });
    expect(sent('POST /api/models')[0]!['picture']).not.toHaveProperty('source');
    expect(scene.most).toBe(1);
  });

  it.each([
    ['a refused upload', () => (answers['POST /api/models/pictures'] = problem(429, 'REQUEST_INVALID'))],
    ['a failed drawing', () => (scene.take = () => Promise.resolve({ error: 'context-lost' }))],
  ])('%s does not stop the save', async (_, broken) => {
    broken();
    const user = await newModel();
    await waitFor(() => expect(scene.taken).toHaveLength(1));
    await user.click(await draft());
    await waitFor(() => expect(sent('POST /api/models')).toHaveLength(1));
    expect(sent('POST /api/models')[0]).not.toHaveProperty('picture');
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ title: t('form.picture.notSaved.title') })),
    );
  });

  it('refused by the create is left out of it', async () => {
    answers['POST /api/models'] = (body) =>
      body['picture']
        ? problem(422, 'VALIDATION_FAILED', [{ code: 'UPLOAD_UNKNOWN', pointer: '/picture/pictureId' }])()
        : json(processing, 202);
    const user = await newModel();
    await said('form.picture.automatic');
    await user.click(await draft());
    await waitFor(() => expect(sent('POST /api/models')).toHaveLength(2));
    expect(sent('POST /api/models')[1]).not.toHaveProperty('picture');
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ title: t('form.picture.notSaved.title') })),
    );
  });

  it('says that the drawing failed and draws again on request', async () => {
    scene.take = () => Promise.resolve({ error: 'failed' });
    const user = await newModel();
    await button('common.retry');
    scene.take = null;
    await user.click(await button('common.retry'));
    await said('form.picture.automatic');
  });

  it('is waited for a few seconds only', async () => {
    scene.take = () => new Promise(() => {});
    const user = await newModel();
    await waitFor(() => expect(scene.taken).toHaveLength(1));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await user.click(await draft());
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(sent('POST /api/models')).toHaveLength(0);
    await act(() => vi.advanceTimersByTimeAsync(3000));
    await waitFor(() => expect(sent('POST /api/models')).toHaveLength(1));
    expect(sent('POST /api/models')[0]).not.toHaveProperty('picture');
  });

  it('without WebGL 2 is not made and is said so', async () => {
    webgl = false;
    const user = await newModel();
    await screen.findByText(t('form.picture.noWebglNew.title'));
    await user.click(await draft());
    await waitFor(() => expect(sent('POST /api/models')).toHaveLength(1));
    expect(sent('POST /api/models')[0]).not.toHaveProperty('picture');
    expect(scene.taken).toHaveLength(0);
    expect(showToast).not.toHaveBeenCalledWith(expect.objectContaining({ title: t('form.picture.notSaved.title') }));
  });
});

describe('the picture of a stored model', () => {
  it('is only shown when nothing about it changed', async () => {
    const user = await edit({ pictureId: 'old', pictureView: null });
    await said('form.picture.automatic');
    await waitFor(() => expect(lines()).toContain('GET /api/models/m9/pictures/old'));
    // Through the real client: what is shown is the bytes of the answer.
    await waitFor(() => expect(drawnBlobs).toHaveLength(1));
    expect(new Uint8Array(await drawnBlobs[0]!.arrayBuffer())).toEqual(WEBP);
    expect(screen.getAllByRole('img', { name: t('form.picture.alt', { name: 'Femur' }) })).toHaveLength(1);
    await rename(user);
    await user.click(await save());
    await waitFor(() => expect(sent('PUT /api/models/m9')).toHaveLength(1));
    expect(sent('PUT /api/models/m9')[0]).not.toHaveProperty('picture');
    expect(scene.taken).toHaveLength(0);
  });

  it.each([
    ['the server does not have it', () => problem(404, 'NOT_FOUND')()],
    ['the answer is no picture', () => json('nothing')],
    ['the server fails, again and again', () => problem(500, 'INTERNAL_ERROR')()],
  ])('that cannot be read (%s) is said so, and the form goes on', async (_, answer) => {
    answers['GET /api/models/m9/pictures/old'] = answer;
    const user = await edit({ pictureId: 'old', pictureView: null });
    await screen.findByText(t('form.picture.unreadable'), outside);
    expect(screen.queryByRole('img', { name: t('form.picture.alt', { name: 'Femur' }) })).toBeNull();
    await rename(user);
    await user.click(await save());
    await waitFor(() => expect(sent('PUT /api/models/m9')).toHaveLength(1));
  });

  it('whose bytes cannot be shown is said so, and can be read again or replaced', async () => {
    const user = await edit({ pictureId: 'old', pictureView: null });
    fireEvent.error(await screen.findByRole('img', { name: t('form.picture.alt', { name: 'Femur' }) }));
    await screen.findByText(t('form.picture.unreadable'), outside);
    await user.click(await button('common.retry'));
    expect(await screen.findByRole('img', { name: t('form.picture.alt', { name: 'Femur' }) })).toBeDefined();
    fireEvent.error(screen.getByRole('img', { name: t('form.picture.alt', { name: 'Femur' }) }));
    await user.click(await button('form.picture.change'));
    await user.click(await button('form.picture.apply'));
    await said('form.picture.own');
    expect(screen.queryByText(t('form.picture.unreadable'), outside)).toBeNull();
  });

  it('that is missing is made on request, and saved with the files it was drawn from', async () => {
    const user = await edit();
    await said('form.picture.none');
    expect(scene.taken).toHaveLength(0);
    await user.click(await button('form.picture.create'));
    // The button went with its press: the keyboard stays in the section.
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: t('form.picture.title') }));
    await said('form.picture.automatic');
    await user.click(await save());
    await waitFor(() => expect(sent('PUT /api/models/m9')).toHaveLength(1));
    expect(sent('PUT /api/models/m9')[0]).toMatchObject({
      picture: { pictureId: 'p1', view: null, source: { modelFileId: 's-obj', mainTextureFileId: 's-main' } },
    });
    expect(sent('PUT /api/models/m9')[0]).not.toHaveProperty('files');
  });

  it('is not asked for while the server processes the files', async () => {
    const user = await edit({ processingState: 'processing' });
    await screen.findByText(t('form.picture.processing'));
    expect(screen.queryByRole('button', { name: t('form.picture.create') })).toBeNull();
    await rename(user);
    await user.click(await save());
    await waitFor(() => expect(sent('PUT /api/models/m9')).toHaveLength(1));
    expect(sent('PUT /api/models/m9')[0]).not.toHaveProperty('picture');
    expect(scene.taken).toHaveLength(0);
  });

  it('gets a view of the teacher, which is unsaved until the save', async () => {
    const user = await edit({ pictureId: 'old', pictureView: null });
    await user.click(await button('form.picture.change'));
    await user.click(await button('form.picture.apply'));
    await said('form.picture.own');
    expect(screen.getByText(t('form.picture.applied'), { selector: 'p:not([aria-live])' })).toBeDefined();
    expect(scene.taken.map((x) => x.view)).toEqual(['shown']);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: t('form.picture.change') })),
    );
    await user.click(screen.getByRole('link', { name: 'Informace' }));
    await screen.findByRole('alertdialog', { name: t('form.leave.title') });
    await user.click(screen.getByRole('button', { name: t('form.leave.stay') }));
    await user.click(await save());
    await waitFor(() => expect(sent('PUT /api/models/m9')).toHaveLength(1));
    expect(sent('PUT /api/models/m9')[0]).toMatchObject({
      picture: { pictureId: 'p1', view: { position: [1, 2, 3], target: [0, 0, 0] } },
    });
  });

  it('goes back to the automatic one', async () => {
    const user = await edit({ pictureId: 'old', pictureView: view });
    await said('form.picture.own');
    await user.click(await button('form.picture.restore'));
    await said('form.picture.automatic');
    await user.click(await save());
    await waitFor(() => expect(sent('PUT /api/models/m9')).toHaveLength(1));
    expect(sent('PUT /api/models/m9')[0]).toMatchObject({ picture: { view: null } });
  });

  it('keeps the form when it was the only change and could not be uploaded', async () => {
    answers['POST /api/models/pictures'] = problem(422, 'IMAGE_QUOTA_EXCEEDED');
    const user = await edit();
    await user.click(await button('form.picture.create'));
    await said('form.picture.automatic');
    await user.click(await save());
    await screen.findByText(t('form.picture.quota'));
    expect(sent('PUT /api/models/m9')).toHaveLength(0);
  });

  it('refused by the save is left out of it', async () => {
    answers['PUT /api/models/m9'] = (body) =>
      body['picture']
        ? problem(422, 'VALIDATION_FAILED', [{ code: 'UPLOAD_UNKNOWN', pointer: '/picture/pictureId' }])()
        : json(processing, 202);
    const user = await edit();
    await user.click(await button('form.picture.create'));
    await said('form.picture.automatic');
    await rename(user);
    await user.click(await save());
    await waitFor(() => expect(sent('PUT /api/models/m9').at(-1)).not.toHaveProperty('picture'));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: t('form.name') })).toBeNull());
  });

  it('drawn from files that changed under the same version is drawn again from the new ones', async () => {
    const newer = {
      ...stored,
      model: { ...stored.model, id: 'n-obj' },
    };
    answers['PUT /api/models/m9'] = (body) =>
      (body['picture'] as { source: { modelFileId: string } }).source.modelFileId === 'n-obj'
        ? json(processing, 202)
        : problem(409, 'VERSION_CONFLICT')();
    const user = await edit();
    await user.click(await button('form.picture.create'));
    await said('form.picture.automatic');
    server = newer;
    await user.click(await save());
    await waitFor(() => expect(sent('PUT /api/models/m9')).toHaveLength(2));
    expect(sent('PUT /api/models/m9')[1]).toMatchObject({ picture: { source: { modelFileId: 'n-obj' } } });
    expect(scene.taken.at(-1)!.model).toMatchObject({ url: '/api/models/m9/files/n-obj' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('of a new main texture keeps the chosen view', async () => {
    const user = await edit({ pictureId: 'old', pictureView: view });
    await user.upload(fileInput(), jpg('novy.jpg'));
    await user.click(await screen.findByRole('radio', { name: new RegExp('novy') }));
    await screen.findByText(t('form.picture.newTexture'), { selector: 'p:not([aria-live])' });
    await said('form.picture.own');
    expect(scene.taken.at(-1)).toMatchObject({ view, model: { mainTextureUrl: 'blob:test/novy.jpg' } });
  });

  it('of a new model file is automatic again, and the form says why', async () => {
    const user = await edit({ pictureId: 'old', pictureView: view });
    await user.upload(fileInput(), obj());
    await user.click(await screen.findByRole('button', { name: t('conflict.replace') }));
    await screen.findByText(t('form.picture.newModel'), { selector: 'p:not([aria-live])' });
    await said('form.picture.automatic');
    expect(scene.taken.at(-1)!.view).toBeNull();
  });
});

describe('a save and the picture, when something goes wrong', () => {
  const toasts = () => vi.mocked(showToast).mock.calls.map((c) => (c[0] as { title: string }).title);
  const puts = () => sent('PUT /api/models/m9') as unknown as Record<string, unknown>[];
  const refused = () =>
    problem(422, 'VALIDATION_FAILED', [{ code: 'UPLOAD_UNKNOWN', pointer: '/picture/pictureId' }])();
  const ownView = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await button('form.picture.change'));
    await user.click(await button('form.picture.apply'));
    await said('form.picture.own');
  };
  const made = async () => {
    const user = await edit();
    await user.click(await button('form.picture.create'));
    await said('form.picture.automatic');
    return user;
  };
  const pause = (ms: number) => act(() => new Promise((done) => setTimeout(done, ms)));

  it('a lost answer to a save that was stored: saved again, the picture is not sent or said lost', async () => {
    let online = true;
    answers['PUT /api/models/m9'] = () => {
      online = false;
      server = { ...stored, name: 'Femur 2', version: 4, pictureId: 'p1', pictureView: null };
      throw new TypeError('network');
    };
    answers['GET /api/models/m9'] = () => {
      if (!online) throw new TypeError('network');
      return json(server);
    };
    const user = await made();
    await rename(user);
    await user.click(await save());
    await waitFor(() => expect(puts()).toHaveLength(1));
    await pause(500);
    online = true;
    delete answers['PUT /api/models/m9'];
    await user.click(await save());
    await waitFor(() => expect(puts()).toHaveLength(2));
    await pause(300);
    expect(puts()[1]!['picture']).toBeUndefined();
    expect(toasts()).not.toContain(t('form.picture.notSaved.title'));
  });

  it('refused when it is the only change: nothing else is sent, the view stays, the next save uploads it again', async () => {
    answers['PUT /api/models/m9'] = refused;
    const user = await edit({ pictureId: 'old', pictureView: null });
    await ownView(user);
    await user.click(await save());
    await screen.findByText(t('form.picture.onlyFailed'), outside);
    expect(puts()).toHaveLength(1);
    expect(screen.getByText(t('form.picture.own'), { selector: '[data-picture-state]' })).toBeDefined();
    delete answers['PUT /api/models/m9'];
    await user.click(await save());
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(uploads).toBe(2);
  });

  it('is uploaded once while the save is tried again', async () => {
    answers['PUT /api/models/m9'] = problem(403, 'FORBIDDEN');
    const user = await made();
    await user.click(await save());
    await waitFor(() => expect(puts()).toHaveLength(1));
    await pause(200);
    await user.click(await save());
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(uploads).toBe(1);
  });

  it('a draft whose picture is refused is published without it, and says so', async () => {
    answers['PUT /api/models/m9'] = refused;
    answers['POST /api/models/m9/publish'] = () => json({ ...stored, state: 'published', version: 4 });
    const user = await made();
    await user.click(await button('form.publish'));
    await waitFor(() => expect(lines()).toContain('POST /api/models/m9/publish'));
    await waitFor(() => expect(toasts()).toContain(t('form.picture.notSaved.title')));
    expect(puts()).toHaveLength(1);
  });

  it('and publishing fails too: the picture is still said', async () => {
    answers['POST /api/models/pictures'] = problem(422, 'IMAGE_QUOTA_EXCEEDED');
    answers['POST /api/models/m9/publish'] = problem(400, 'REQUEST_INVALID');
    const user = await newModel();
    await said('form.picture.automatic');
    await user.click(await button('form.publish'));
    // MOD-052: no origin said for this new model, so publishing asks first.
    await user.click(await button('form.warningsDialog.publish'));
    await waitFor(() => expect(toasts()).toContain(t('form.picture.notSaved.title')), { timeout: 10_000 });
  });

  it('one limit for the whole save, also when it has to draw again', async () => {
    let upload!: () => void;
    const held = new Promise<void>((done) => (upload = done));
    const user = await made();
    answers['PUT /api/models/m9'] = (body) =>
      body['picture'] ? problem(409, 'VERSION_CONFLICT')() : json(processing, 202);
    answers['POST /api/models/pictures'] = () => json({ pictureId: 'p1' }, 201);
    const real = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/models/pictures')) await held;
      return real(input, init);
    });
    server = { ...stored, model: { ...stored.model, id: 'n-obj' } };
    scene.take = () => new Promise(() => {});
    try {
      await rename(user);
      vi.useFakeTimers({ shouldAdvanceTime: true });
      await user.click(await save());
      await act(() => vi.advanceTimersByTimeAsync(4_800));
      upload();
      await waitFor(() => expect(puts()).toHaveLength(1));
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(puts()).toHaveLength(2);
    } finally {
      api.mockImplementation(real);
    }
  });

  it('left while the save waits for the only change: says it was not saved', async () => {
    const user = await edit();
    scene.take = () => new Promise(() => {});
    await user.click(await button('form.picture.create'));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await user.click(await save());
    await user.click(screen.getByRole('link', { name: 'Informace' }));
    await user.click(await screen.findByRole('button', { name: i18n.t('common:save.leave.leave') }));
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(toasts()).toContain(t('form.left.notSaved'));
    expect(puts()).toHaveLength(0);
  });

  it('"Zrušit" while the view is taken cancels it', async () => {
    const user = await edit({ pictureId: 'old', pictureView: null });
    let done!: (result: unknown) => void;
    await user.click(await button('form.picture.change'));
    scene.take = () => new Promise((resolve) => (done = resolve));
    await user.click(await button('form.picture.apply'));
    const cancels = screen.getAllByRole('button', { name: t('common.cancel') });
    await user.click(cancels.find((one) => one.closest('section'))!);
    await act(async () => done({ picture: new Blob(['x']), view, files: {} }));
    expect(screen.queryByText(t('form.picture.own'))).toBeNull();
    expect(screen.queryByText(t('form.picture.applied'), outside)).toBeNull();
  });

  it('"Vrátit automatický obrázek" leaves the keyboard in the section', async () => {
    const user = await edit({ pictureId: 'old', pictureView: view });
    await said('form.picture.own');
    scene.take = () => new Promise(() => {});
    await user.click(await button('form.picture.restore'));
    await pause(100);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: t('form.picture.title') }));
  });

  it('each state is said once, a failed "Použít záběr" too', async () => {
    const announced = (text: string) =>
      [...document.querySelectorAll('[role="status"],[role="alert"],[aria-live]:not([aria-live="off"])')].filter((e) =>
        e.textContent?.includes(text),
      ).length;
    let fail!: (result: unknown) => void;
    const user = await edit();
    scene.take = () => new Promise((done) => (fail = done));
    await user.click(await button('form.picture.create'));
    await waitFor(() => expect(scene.taken).toHaveLength(1));
    expect(announced(t('form.picture.creating'))).toBe(1);
    await act(async () => fail({ error: 'failed' }));
    expect(announced(t('form.picture.failed'))).toBe(1);
    cleanup();
    scene.take = null;
    const again = await edit({ pictureId: 'old', pictureView: view });
    await said('form.picture.own');
    await again.click(await button('form.picture.change'));
    scene.take = () => Promise.resolve({ error: 'context-lost' });
    await again.click(await button('form.picture.apply'));
    await waitFor(() => expect(announced(t('form.picture.failed'))).toBe(1));
  });

  it('a view chosen over another model file is not taken along', async () => {
    const user = await edit({ pictureId: 'old', pictureView: null });
    await ownView(user);
    await user.upload(fileInput(), new File(['v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nf 1/1 2/1 3/1\n'], 'femur.obj'));
    await user.click(await button('conflict.replace'));
    await screen.findByText(t('form.picture.newModel'), outside);
    await said('form.picture.automatic');
  });

  it('a stored picture still on its way is not called anything yet', async () => {
    const real = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) =>
      String(input).endsWith('/pictures/old') ? new Promise<Response>(() => {}) : real(input, init),
    );
    try {
      await edit({ pictureId: 'old', pictureView: null });
      await button('form.picture.change');
      expect(screen.queryByText(t('form.picture.automatic'))).toBeNull();
    } finally {
      api.mockImplementation(real);
    }
  });

  it('a drawing that does not end is given up', async () => {
    const user = await edit();
    scene.take = () => new Promise(() => {});
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await user.click(await button('form.picture.create'));
    await waitFor(() => expect(scene.taken).toHaveLength(1));
    await act(() => vi.advanceTimersByTimeAsync(74_000));
    expect(screen.queryByText(t('form.picture.failed'), outside)).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await screen.findByText(t('form.picture.failed'), outside);
    expect(screen.queryByTestId('viewer')).toBeNull();
  });

  it('a new picture that cannot be read keeps what was typed while the form was saving', async () => {
    let finish!: () => void;
    const held = new Promise<void>((done) => (finish = done));
    answers['GET /api/models/m9/pictures/p1'] = () => json('nothing');
    const real = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) => {
      if (init?.method === 'PUT') await held;
      return real(input, init);
    });
    try {
      const user = await made();
      await user.click(await save());
      await waitFor(() => expect(uploads).toBe(1));
      await pause(200);
      await rename(user);
      finish();
      await screen.findByText(t('form.picture.unreadable'), outside);
      expect(screen.getByRole<HTMLInputElement>('textbox', { name: t('form.name') }).value).toBe('Femur 2');
    } finally {
      api.mockImplementation(real);
    }
  });

  it.each([
    ['the server', 'PUT /api/models/m9', () => refused()],
    ['the upload', 'POST /api/models/pictures', problem(429, 'REQUEST_INVALID')],
  ])(
    'a draft whose picture %s refuses and whose publishing fails: publishing failed, not the save',
    async (_, line, answer) => {
      answers[line] = answer;
      answers['POST /api/models/m9/publish'] = problem(400, 'REQUEST_INVALID');
      const user = await made();
      await user.click(await button('form.publish'));
      await screen.findByText(t('form.publishFailed.title'), outside);
      expect(toasts()).toContain(t('form.picture.notSaved.title'));
      expect(screen.queryByText(t('form.picture.onlyFailed'), outside)).toBeNull();
      expect(screen.queryByText(t('form.saveFailed'), outside)).toBeNull();
    },
  );

  it('a failed "Použít záběr" is forgotten with the automatic picture back', async () => {
    const user = await edit({ pictureId: 'old', pictureView: view });
    await said('form.picture.own');
    await user.click(await button('form.picture.change'));
    scene.take = () => Promise.resolve({ error: 'context-lost' });
    await user.click(await button('form.picture.apply'));
    await screen.findByText(t('form.picture.failed'), outside);
    scene.take = null;
    await user.click(await button('form.picture.restore'));
    await said('form.picture.automatic');
    expect(screen.queryByText(t('form.picture.failed'))).toBeNull();
    expect(screen.getByText(t('form.picture.restored'), { selector: '[aria-live="polite"]' })).toBeDefined();
  });

  it('a view taken while the form is saving stays unsaved', async () => {
    let finish!: () => void;
    const held = new Promise<void>((done) => (finish = done));
    const real = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) => {
      if (init?.method === 'PUT') await held;
      return real(input, init);
    });
    try {
      const user = await edit({ pictureId: 'old', pictureView: null });
      await rename(user);
      await user.click(await save());
      await ownView(user);
      finish();
      await waitFor(() => expect(toasts()).toContain(t('form.savedEarlier')));
      expect(screen.getByText(t('form.picture.applied'), { selector: 'p:not([aria-live])' })).toBeDefined();
    } finally {
      api.mockImplementation(real);
    }
  });

  it('"Změnit záběr" opens at the view of one\'s own, saved or only used', async () => {
    const user = await edit({ pictureId: 'old', pictureView: view });
    await user.click(await button('form.picture.change'));
    await waitFor(() => expect(scene.opened).toEqual([view]));
    await user.click(await button('form.picture.apply'));
    scene.opened = [];
    await user.click(await button('form.picture.change'));
    // What "Použít záběr" took, not yet saved.
    await waitFor(() => expect(scene.opened).toEqual([{ position: [1, 2, 3], target: [0, 0, 0] }]));
  });

  it('"Změnit záběr" of the automatic picture opens at the default view', async () => {
    const user = await edit({ pictureId: 'old', pictureView: null });
    await user.click(await button('form.picture.change'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: t('form.picture.apply') })).toHaveProperty('disabled', false),
    );
    expect(scene.opened).toEqual([]);
  });
});

describe('the picture keeps its place and the keyboard (#994)', () => {
  const heading = () => screen.getByRole('heading', { name: t('form.picture.title') });
  const row = (name: string) => screen.getByRole('button', { name }).parentElement;

  it('keeps the keyboard in the section when a new texture takes the button away', async () => {
    await edit({ pictureId: 'old', pictureView: null });
    const change = await button('form.picture.change');
    change.focus();
    // Dropped on the form, not picked: the focus does not move by the teacher's hand.
    fireEvent.change(fileInput(), { target: { files: [jpg('novy.jpg')] } });
    fireEvent.click(await screen.findByRole('radio', { name: /novy/ }));
    await waitFor(() => expect(document.activeElement).toBe(heading()));
  });

  it('says in the place of the picture that it is being made', async () => {
    scene.take = () => new Promise(() => {});
    await newModel();
    await screen.findByText(t('form.picture.creating'), { selector: 'p:not([aria-live])' });
    expect((await button('form.picture.change')).hasAttribute('disabled')).toBe(true);
  });

  it('puts the actions of an unreadable picture in one row with its text', async () => {
    answers['GET /api/models/m9/pictures/old'] = problem(404, 'NOT_FOUND');
    await edit({ pictureId: 'old', pictureView: null });
    const title = await screen.findByText(t('form.picture.unreadable'), outside);
    expect(row(t('common.retry'))).toBe(row(t('form.picture.change')));
    expect(title.closest('div')!.parentElement).toBe(row(t('common.retry'))!.parentElement);
  });
});
