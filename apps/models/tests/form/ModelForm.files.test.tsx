// @vitest-environment jsdom
// #241 and #244 in the real form over a fake API (fetch): the teacher chooses the main texture whatever the upload order,
// previews the model before saving, "Přejít na soubor" focuses and marks the row; editing a model shows its stored
// files in their groups, a new file joins them (the model file is not uploaded again), removing is explicit.
import { act, cleanup, configure, fireEvent, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import { ApiError, followOperation, uploadFile } from '@mish/api-client';
import { showToast } from '@mish/ui/toast';
import { problemMessage, type I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { goTo, loadI18n, remote } from '../render';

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

// The viewer as a stand-in that shows what the preview handed it.
const viewer = vi.hoisted(() => ({ last: null as null | Record<string, unknown> }));
vi.mock('@mish/3d-viewer', async (original) => {
  const actual = await original<typeof import('@mish/3d-viewer')>();
  return {
    ...actual,
    ModelViewer: (props: Record<string, unknown>) => {
      viewer.last = props;
      return <div data-testid="viewer" />;
    },
  };
});

type Node = { uploadId: string; name: string; fileSenseType: string; relatedFiles?: Node[] };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  });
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
/** DEVCR MAJOR-1 / NIT-3: a GLB that keeps its own texture (other textures only, one with areas) and a background. */
const glbOwn = {
  ...stored,
  id: 'm8',
  model: {
    id: 'g-glb',
    name: 'femur.glb',
    senseType: 'MODEL',
    size: 4096,
    relatedFiles: [
      {
        id: 'g-upony',
        name: 'upony',
        senseType: 'OTHER_TEXTURE',
        size: 1024,
        relatedFiles: [{ id: 'g-csv', name: 'upony.csv', senseType: 'CSV_FILE', size: 40 }],
      },
      { id: 'g-bg', name: 'pozadi.jpg', senseType: 'BACKGROUND_IMAGE', size: 512, relatedFiles: [] },
      { id: 'g-svaly', name: 'Svaly', senseType: 'OTHER_TEXTURE', size: 1024, relatedFiles: [] },
    ],
  },
  mainTexture: null,
  otherTextures: [{ id: 'g-upony', name: 'upony', textureFileId: 'g-upony', csvContent: '#ff0000;Úpon\n' }],
};
const bodies: { method: string; path: string; body: unknown }[] = [];
const api = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  bodies.push({ method, path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : null });
  const processing = {
    id: 'proc',
    kind: 'model-processing',
    state: 'succeeded',
    created: 'x',
    resource: { type: 'model', id: 'm9' },
  };
  if (method === 'POST' && url.pathname === '/api/models') return json(processing, 202);
  if (method === 'PUT' && url.pathname === '/api/models/m9') return json(processing, 202);
  if (method === 'POST' && url.pathname === '/api/models/m9/impact')
    return json({ quizzes: [], chapters: [], relinked: [], removed: [], added: [] });
  if (method === 'GET' && url.pathname === '/api/models/m9') return json(stored);
  if (method === 'GET' && url.pathname === '/api/models/m8') return json(glbOwn);
  if (method === 'POST' && url.pathname === '/api/models/m8/impact')
    return json({ quizzes: [], chapters: [], relinked: [], removed: [], added: [] });
  if (method === 'PUT' && url.pathname === '/api/models/m8') return json(processing, 202);
  return json({ type: 'x', title: 'x', status: 404, code: 'NOT_FOUND' }, 404);
});
const sent = (method: string, path: string) => bodies.filter((b) => b.method === method && b.path === path);

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', api);
  vi.stubGlobal(
    'URL',
    Object.assign(URL, {
      createObjectURL: (b: Blob) => `blob:test/${(b as File).name}`,
      revokeObjectURL: () => undefined,
    }),
  );
  const previous = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: 30_000 });
  try {
    await Promise.all([
      import('@mish/ui/dialog'),
      import('../../src/form/ModelForm'),
      import('../../src/form/FormPreview'),
    ]);
  } finally {
    configure({ asyncUtilTimeout: previous });
  }
}, 60_000);
beforeEach(() => {
  api.mockClear();
  bodies.length = 0;
  viewer.last = null;
  vi.mocked(showToast).mockClear();
});
afterEach(() => cleanup());

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`models:${key}`, values);
const JPEG = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0, 64, 0, 64, 0x01, 0x01, 0x11, 0x00,
  0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x12, 0xff, 0xd9,
]);
const jpg = (name: string) => new File([JPEG], name, { type: 'image/jpeg' });
const csv = (name: string) => new File(['#ff0000;Hlavice\n#00ff00;Krček\n'], name, { type: 'text/csv' });
const obj = () => new File(['v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nf 1/1 2/1 3/1\n'], 'femur.obj');
const fileInput = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
const allClean = async (count: number) =>
  waitFor(() => expect(screen.getAllByText(t('file.status.clean'))).toHaveLength(count));

/** The femur of #241: three textures, the secondary ones first, each with its CSV. */
async function uploadFemur() {
  const user = userEvent.setup();
  render(remote(i18n, '/models/new'));
  await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'Femur');
  await user.upload(fileInput(), [
    obj(),
    jpg('femur.1001-parts1.jpg'),
    csv('femur.1001-parts1.csv'),
    jpg('femur.1001.jpg'),
    jpg('femur.1001-parts2.jpg'),
    csv('femur.1001-parts2.csv'),
  ]);
  await allClean(6);
  return user;
}

/** "Odebrat <file>" (the file name is in a visually hidden part of the button). */
const removeButton = (name: string) =>
  screen.getByRole('button', {
    name: (accessible) => accessible.replace(/\s/g, '') === `${t('file.remove')}${name}`.replace(/\s/g, ''),
  });
const mainRadio = (name: string) => screen.getByRole('radio', { name: `${t('file.mainChoice')} ${name}` });

/** A GLB with `images` textures of its own, from its JSON chunk alone. */
const glb = (images: number) => {
  const chunk = JSON.stringify({
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ count: 3 }],
    images: Array(images).fill({ uri: 'x' }),
  });
  const body = new TextEncoder().encode(chunk.padEnd(Math.ceil(chunk.length / 4) * 4, ' '));
  const bytes = new Uint8Array(20 + body.length);
  const view = new DataView(bytes.buffer);
  [0x46546c67, 2, bytes.length, body.length, 0x4e4f534a].forEach((word, i) => view.setUint32(i * 4, word, true));
  bytes.set(body, 20);
  return new File([bytes], 'femur.glb');
};

/** The findings are listed only when asked (CH-059). */
const openList = async () => {
  const toggle = await screen.findByRole('button', { name: t('check.list') });
  if (toggle.getAttribute('aria-expanded') === 'false') await userEvent.click(toggle);
};

describe('#241 main texture, preview and "Přejít na soubor"', () => {
  it('the first image is the main one until the teacher chooses another; the tree sent follows the choice', async () => {
    const user = await uploadFemur();
    expect((mainRadio('femur.1001-parts1.jpg') as HTMLInputElement).checked).toBe(true);
    // The CSV of the (wrong) main texture is an error with a link to its file.
    await openList();
    expect(
      screen.getByText(t('check.UNPLACED_CSV_FOR_MAIN_TEXTURE', { file: 'femur.1001-parts1.csv' }), { exact: false }),
    ).toBeTruthy();

    await user.click(mainRadio('femur.1001.jpg'));
    expect((mainRadio('femur.1001.jpg') as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('POST', '/api/models')).toHaveLength(1));
    const tree = (
      sent('POST', '/api/models')[0]!.body as {
        files: { relatedFiles: { uploadId: string; fileSenseType: string; relatedFiles: unknown[] }[] };
      }
    ).files;
    expect(tree.relatedFiles.map((n) => [n.uploadId, n.fileSenseType, n.relatedFiles.length])).toEqual([
      ['u-femur.1001.jpg', 'MAIN_TEXTURE', 0],
      ['u-femur.1001-parts1.jpg', 'OTHER_TEXTURE', 1],
      ['u-femur.1001-parts2.jpg', 'OTHER_TEXTURE', 1],
    ]);
  });

  it('the main texture choice is a group of radios usable with the keyboard', async () => {
    const user = await uploadFemur();
    mainRadio('femur.1001-parts1.jpg').focus();
    await user.keyboard('{ArrowDown}');
    expect((mainRadio('femur.1001.jpg') as HTMLInputElement).checked).toBe(true);
  });

  it('a preview once every file passed the checks: the same viewer over the local files, its texture switch and areas', async () => {
    const user = await uploadFemur();
    expect(screen.queryByRole('button', { name: t('form.preview.show') })).toBeNull(); // the CSV-on-main error
    await user.click(mainRadio('femur.1001.jpg'));
    await user.click(await screen.findByRole('button', { name: t('form.preview.show') }));
    await screen.findByTestId('viewer');
    await waitFor(() => expect((viewer.last?.['areas'] as unknown[]).length).toBe(4));
    const [model] = viewer.last?.['models'] as {
      url: string;
      mainTextureUrl: string;
      textures: { id: string; url: string }[];
    }[];
    expect(model!.url).toBe('blob:test/femur.obj');
    expect(model!.mainTextureUrl).toBe('blob:test/femur.1001.jpg');
    expect(model!.textures.map((x) => x.url)).toEqual([
      'blob:test/femur.1001-parts1.jpg',
      'blob:test/femur.1001-parts2.jpg',
    ]);
    // The texture switch of the detail (the viewer's texture choice, VUI): main + two others.
    expect((viewer.last?.['textures'] as unknown[]).length).toBe(3);
    expect(viewer.last?.['onTextureChange']).toBeTypeOf('function');
    // Nothing was saved by previewing.
    expect(sent('POST', '/api/models')).toHaveLength(0);
  });

  it('"Přejít na soubor" focuses the row of the file and marks it', async () => {
    const user = await uploadFemur();
    await openList();
    const link = screen.getAllByRole('link', { name: t('check.goToFile') })[0]!;
    await user.click(link);
    const row = within(screen.getByRole('list', { name: t('form.group.areas') }))
      .getAllByText('femur.1001-parts1.csv')[0]!
      .closest('li')!;
    expect(document.activeElement).toBe(row);
    expect(row.hasAttribute('data-highlighted')).toBe(true);
  });
});

describe('#244 editing keeps the stored files', () => {
  async function openEdit() {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    return user;
  }

  it('the stored files sit in their groups (name, size, main texture, CSV areas); no "Nahradit soubory" list', async () => {
    await openEdit();
    const model = screen.getByRole('list', { name: t('form.group.model') });
    expect(model.textContent).toContain('femur.obj');
    const textures = screen.getByRole('list', { name: t('form.group.textures') });
    expect(textures.textContent).toContain('Povrch');
    expect((mainRadio('Povrch') as HTMLInputElement).checked).toBe(true);
    const areas = screen.getByRole('list', { name: t('form.group.areas') });
    expect(within(areas).getAllByText('femur.1001-parts1.csv')[0]!.closest('li')!.textContent).toContain(
      t('file.areas', { count: 2 }),
    );
    expect(screen.queryByText(t('form.group.missing'))).toBeNull();
  });

  it('only a name change sends no files; a new texture joins the stored ones – the model file is not uploaded again', async () => {
    const user = await openEdit();
    const name = screen.getByRole('textbox', { name: t('form.name') });
    await user.clear(name);
    await user.type(name, 'Femur 2');
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/models/m9')).toHaveLength(1));
    expect(sent('PUT', '/api/models/m9')[0]!.body).not.toHaveProperty('files');
    expect(sent('POST', '/api/models/m9/impact')).toHaveLength(0);
    cleanup();
    bodies.length = 0;

    const again = await openEdit();
    await again.upload(fileInput(), jpg('femur.1001-parts2.jpg'));
    await allClean(1);
    await again.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/models/m9')).toHaveLength(1));
    const files = (
      sent('PUT', '/api/models/m9')[0]!.body as {
        files: { uploadId: string; relatedFiles: { uploadId: string; relatedFiles: { uploadId: string }[] }[] };
      }
    ).files;
    expect(files.uploadId).toBe('s-obj');
    expect(files.relatedFiles.map((n) => n.uploadId)).toEqual(['s-main', 's-parts1', 'u-femur.1001-parts2.jpg']);
    expect(files.relatedFiles[1]!.relatedFiles.map((n) => n.uploadId)).toEqual(['s-csv1']);
    // MOD-019: the impact preview saw the same tree first.
    expect((sent('POST', '/api/models/m9/impact')[0]!.body as { files: unknown }).files).toEqual(files);
  });

  it.each(['form.saveDraft', 'form.publish'])(
    'once the impact of "%s" is known, its button says that it saves (#764)',
    async (name) => {
      const user = await openEdit();
      await user.upload(fileInput(), jpg('femur.1001-parts2.jpg'));
      await allClean(1);
      const real = api.getMockImplementation()!;
      onTestFinished(() => void api.mockImplementation(real));
      let answer!: (response: Response) => void;
      api.mockImplementation((input, init) =>
        init?.method === 'PUT' ? new Promise<Response>((resolve) => (answer = resolve)) : real(input, init),
      );
      const button = screen.getByRole('button', { name: t(name) });
      await user.click(button);
      // The warnings about the files are asked about first.
      if (name === 'form.publish')
        await user.click(await screen.findByRole('button', { name: t('form.warningsDialog.publish') }));
      await waitFor(() =>
        expect(api.mock.calls.filter(([, init]) => init?.method === 'PUT').length).toBeGreaterThan(0),
      );
      await waitFor(() => expect(within(button).getByRole('progressbar', { name: t('form.saving') })).toBeTruthy());
      // The save ends here: one still waiting gives up after 90 s, inside whatever test runs then.
      await act(async () => answer(json({ type: 'x', title: 'x', status: 422, code: 'VALIDATION_FAILED' }, 422)));
      expect(await screen.findByText(t('form.saveFailed'))).toBeTruthy();
    },
  );

  it('removing the stored model file asks first; Ponechat keeps it', async () => {
    const user = await openEdit();
    await user.click(removeButton('femur.obj'));
    const dialog = await screen.findByRole('alertdialog', { name: t('file.removeModel.title', { name: 'femur.obj' }) });
    await user.click(within(dialog).getByRole('button', { name: t('file.removeModel.keep') }));
    expect(screen.getByRole('list', { name: t('form.group.model') }).textContent).toContain('femur.obj');
    await user.click(removeButton('femur.obj'));
    await user.click(await screen.findByRole('button', { name: t('file.removeModel.remove') }));
    await waitFor(() =>
      expect(screen.getByRole('list', { name: t('form.group.model') }).textContent).not.toContain('femur.obj'),
    );
    // Only not filled in now (CH-059): a word in the line of what is left.
    expect(screen.getByRole('button', { name: t('check.todo.file') })).toBeTruthy();
  });

  it('a stored texture is removed at once (no dialog); its CSV texture becoming the main one is an error to fix', async () => {
    const user = await openEdit();
    await user.click(removeButton('Povrch'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('list', { name: t('form.group.textures') }).textContent).not.toContain('Povrch');
    await openList();
    expect(
      screen.getAllByText(t('check.UNPLACED_CSV_FOR_MAIN_TEXTURE', { file: 'femur.1001-parts1.csv' }), { exact: false })
        .length,
    ).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    expect(screen.getByRole('alert').textContent).toContain(t('form.blocked'));
    expect(sent('PUT', '/api/models/m9')).toHaveLength(0);
  });

  it('a picture of areas with the name of a stored one offers to replace it; the areas file stays with it', async () => {
    const user = await openEdit();
    await user.upload(fileInput(), jpg('femur.1001-parts1.jpg'));
    const dialog = await screen.findByRole('dialog', {
      name: t('conflict.duplicate.title', { name: 'femur.1001-parts1' }),
    });
    await user.click(within(dialog).getByRole('button', { name: t('conflict.replace') }));
    await allClean(1);
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/models/m9')).toHaveLength(1));
    const tree = (sent('PUT', '/api/models/m9')[0]!.body as { files: { relatedFiles: Node[] } }).files;
    expect(tree.relatedFiles.map((n) => [n.name, n.fileSenseType, n.relatedFiles?.map((c) => c.uploadId)])).toEqual([
      ['Povrch', 'MAIN_TEXTURE', []],
      ['femur.1001-parts1', 'OTHER_TEXTURE', ['s-csv1']],
    ]);
    expect(tree.relatedFiles[1]!.uploadId).not.toBe('s-parts1');
  });

  it('a replaced main texture stays the main one', async () => {
    const user = await openEdit();
    await user.upload(fileInput(), jpg('Povrch.jpg'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.replace') }));
    await allClean(1);
    expect((mainRadio('Povrch.jpg') as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/models/m9')).toHaveLength(1));
    const tree = (sent('PUT', '/api/models/m9')[0]!.body as { files: { relatedFiles: Node[] } }).files;
    expect(tree.relatedFiles[0]).toMatchObject({ name: 'Povrch', fileSenseType: 'MAIN_TEXTURE' });
    expect(tree.relatedFiles[0]!.uploadId).not.toBe('s-main');
  });

  /** Renames the stored areas picture, then replaces it by a file of that name: its areas file is named otherwise. */
  async function replaceRenamed(file = 'Úpony.jpg') {
    const user = await openEdit();
    const name = screen.getByRole('textbox', { name: t('file.textureName', { name: 'femur.1001-parts1' }) });
    await user.clear(name);
    await user.type(name, 'Úpony');
    await user.upload(fileInput(), jpg(file));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.replace') }));
    await allClean(1);
    return user;
  }
  async function savedAreas(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/models/m9')).toHaveLength(1));
    const tree = (sent('PUT', '/api/models/m9')[0]!.body as { files: { relatedFiles: Node[] } }).files;
    expect(tree.relatedFiles).toHaveLength(2);
    const areas = tree.relatedFiles[1]!;
    expect(areas.uploadId).not.toBe('s-parts1');
    return [areas.name, areas.relatedFiles?.map((c) => c.uploadId)];
  }

  it('a replaced picture of areas that was renamed keeps its areas file', async () => {
    const user = await replaceRenamed();
    expect(await savedAreas(user)).toEqual(['Úpony', ['s-csv1']]);
  });

  it('…also when it is renamed again afterwards', async () => {
    const user = await replaceRenamed();
    const name = screen.getByRole('textbox', { name: t('file.textureName', { name: 'Úpony.jpg' }) });
    await user.clear(name);
    await user.type(name, 'Svaly');
    expect(await savedAreas(user)).toEqual(['Svaly', ['s-csv1']]);
  });

  it.each(['Úpony.csv', 'femur.1001-parts1.csv'])('…and a new areas file %s replaces the old one', async (file) => {
    const user = await replaceRenamed();
    await user.upload(fileInput(), csv(file));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.replace') }));
    await allClean(2);
    const [, areas] = await savedAreas(user);
    expect(areas).toHaveLength(1);
    expect(areas).not.toEqual(['s-csv1']);
  });

  it.each(['infected', 'broken off'])(
    'a replacing upload that is %s: removing it brings the stored picture back',
    async (how) => {
      if (how === 'broken off') vi.mocked(uploadFile).mockRejectedValueOnce(new Error('network'));
      else
        vi.mocked(followOperation).mockResolvedValueOnce({
          reason: 'finished',
          operation: { id: 'x', state: 'failed', error: { code: 'MALWARE_DETECTED' } },
        } as never);
      const user = await openEdit();
      await user.upload(fileInput(), jpg('femur.1001-parts1.jpg'));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.replace') }));
      await screen.findByText(t(how === 'infected' ? 'file.status.blocked' : 'file.status.interrupted'));
      await user.click(removeButton('femur.1001-parts1.jpg'));
      expect(screen.getByRole('list', { name: t('form.group.textures') }).textContent).toContain('femur.1001-parts1');
      const name = screen.getByRole('textbox', { name: t('form.name') });
      await user.type(name, ' 2');
      await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
      await waitFor(() => expect(sent('PUT', '/api/models/m9')).toHaveLength(1));
      // The stored tree again: nothing about the files is sent.
      expect(sent('PUT', '/api/models/m9')[0]!.body).not.toHaveProperty('files');
    },
  );

  // A file can pass the checks and still be unusable: removing it takes the replacement back all the same.
  it('a replacing picture that passed the checks: removing it brings the stored one back, with its areas file', async () => {
    const user = await openEdit();
    await user.upload(fileInput(), jpg('femur.1001-parts1.jpg'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.replace') }));
    await allClean(1);
    await user.click(removeButton('femur.1001-parts1.jpg'));
    await user.type(screen.getByRole('textbox', { name: t('form.name') }), ' 2');
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/models/m9')).toHaveLength(1));
    expect(sent('PUT', '/api/models/m9')[0]!.body).not.toHaveProperty('files');
  });

  const infect = () =>
    vi.mocked(followOperation).mockResolvedValueOnce({
      reason: 'finished',
      operation: { id: 'x', state: 'failed', error: { code: 'MALWARE_DETECTED' } },
    } as never);
  const replace = async (user: ReturnType<typeof userEvent.setup>, file: File) => {
    await user.upload(fileInput(), file);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.replace') }));
  };
  const blocked = (count: number) =>
    waitFor(() => expect(screen.getAllByText(t('file.status.blocked'))).toHaveLength(count));
  async function renameStored(user: ReturnType<typeof userEvent.setup>) {
    const name = screen.getByRole('textbox', { name: t('file.textureName', { name: 'femur.1001-parts1' }) });
    await user.clear(name);
    await user.type(name, 'Úpony');
  }
  const stored9 = [
    ['Povrch', ['s-main', []]],
    ['Úpony', ['s-parts1', ['s-csv1']]],
  ];
  async function savedTextures(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/models/m9')).toHaveLength(1));
    const tree = (sent('PUT', '/api/models/m9')[0]!.body as { files: { relatedFiles: Node[] } }).files;
    return tree.relatedFiles.map((n) => [n.name, [n.uploadId, n.relatedFiles?.map((c) => c.uploadId)]]);
  }

  it.each([
    ['picture', 'areas file', 'picture', 'areas file'],
    ['picture', 'areas file', 'areas file', 'picture'],
    ['areas file', 'picture', 'picture', 'areas file'],
    ['areas file', 'picture', 'areas file', 'picture'],
  ])('both infected (%s, %s), removed (%s, %s): the stored pair is back', async (a, b, c, d) => {
    const user = await openEdit();
    await renameStored(user);
    const files = { picture: () => jpg('Úpony.jpg'), 'areas file': () => csv('Úpony.csv') };
    const names = { picture: 'Úpony.jpg', 'areas file': 'Úpony.csv' };
    for (const which of [a, b] as (keyof typeof files)[]) {
      infect();
      await replace(user, files[which]());
    }
    await blocked(2);
    for (const which of [c, d] as (keyof typeof files)[]) await user.click(removeButton(names[which]));
    expect(await savedTextures(user)).toEqual(stored9);
  });

  it('an infected areas file and then a new picture: removing the areas file leaves the stored one with it', async () => {
    const user = await openEdit();
    await renameStored(user);
    infect();
    await replace(user, csv('Úpony.csv'));
    await blocked(1);
    await replace(user, jpg('Úpony.jpg'));
    await allClean(1);
    await user.click(removeButton('Úpony.csv'));
    const [, areas] = await savedTextures(user);
    expect(areas).toEqual(['Úpony', [expect.not.stringMatching('s-parts1'), ['s-csv1']]]);
  });

  it.each(['m9', 'm8'])(
    'an infected model file in place of the stored one (%s): removing it brings that back',
    async (id) => {
      const user = userEvent.setup();
      render(remote(i18n, `/models/${id}/edit`));
      const name = await screen.findByRole('textbox', { name: t('form.name') });
      infect();
      await replace(user, new File([obj()], 'jiny.obj'));
      await blocked(1);
      await user.click(removeButton('jiny.obj'));
      await user.type(name, ' 2');
      await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
      await waitFor(() => expect(sent('PUT', `/api/models/${id}`)).toHaveLength(1));
      // Also a GLB that keeps its own texture: the stored tree again, nothing about the files is sent.
      expect(sent('PUT', `/api/models/${id}`)[0]!.body).not.toHaveProperty('files');
    },
  );

  it('a replacement keeps the name for students', async () => {
    const user = await openEdit();
    await user.upload(fileInput(), jpg('FEMUR.1001-parts1.jpg'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.replace') }));
    await allClean(1);
    expect(await savedAreas(user)).toEqual(['femur.1001-parts1', ['s-csv1']]);
  });

  it('the form says how many textures of its own a GLB has, beside the added ones', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.upload(fileInput(), glb(1));
    await allClean(1);
    expect(await screen.findByText(t('check.recognisedOwn', { own: 1, count: 0 }))).toBeTruthy();
    await user.upload(fileInput(), jpg('nova.jpg'));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.glb.additional') }),
    );
    await allClean(2);
    expect(await screen.findByText(t('check.recognisedOwn', { own: 1, count: 1 }))).toBeTruthy();
  });

  it('a stored GLB, whose own textures the form cannot count, is not said to have none', async () => {
    render(remote(i18n, '/models/m8/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    expect(await screen.findByText(t('check.recognisedStored', { count: 2 }))).toBeTruthy();
    // #1001: a model without an orientation is said to lack it, as a note that is neither an error nor a warning.
    await openList();
    const note = screen.getByText(t('check.noOrientation')).closest('li')!;
    expect(note.textContent).toContain(t('check.info'));
    expect(screen.queryByText(t('check.recognised', { type: 'GLB', count: 0 }))).toBeNull();
  });

  it('#262: replacing the GLB that kept its own texture by an OBJ asks for the main texture again; the choice reaches the tree', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m8/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    expect(screen.queryAllByRole('radio')).toEqual([]);
    await user.click(removeButton('femur.glb'));
    await user.click(await screen.findByRole('button', { name: t('file.removeModel.remove') }));
    await user.upload(fileInput(), obj());
    await allClean(1);
    // The OBJ has no own texture: a main texture is chosen again, the first image is it until the teacher picks another.
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    expect(screen.getByRole('list', { name: t('form.group.textures') }).textContent).toContain(t('file.isMain'));
    const [first, second] = screen.getAllByRole('radio') as HTMLInputElement[];
    expect(first!.checked).toBe(true);
    await user.click(second!);
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/models/m8')).toHaveLength(1));
    const tree = (
      sent('PUT', '/api/models/m8')[0]!.body as {
        files: { relatedFiles: { uploadId: string; fileSenseType: string }[] };
      }
    ).files;
    const main = tree.relatedFiles.filter((n) => n.fileSenseType === 'MAIN_TEXTURE').map((n) => n.uploadId);
    expect(main).toEqual(['g-svaly']);
  });

  it('#262: GLB with its own texture -> removed -> another GLB with textures: the question is asked again and a main texture follows', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m8/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.click(removeButton('femur.glb'));
    await user.click(await screen.findByRole('button', { name: t('file.removeModel.remove') }));
    const own = JSON.stringify({
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ count: 3 }],
      images: [{ uri: 'x' }],
    });
    const json = own.padEnd(Math.ceil(own.length / 4) * 4, ' ');
    const body = new TextEncoder().encode(json);
    const bytes = new Uint8Array(20 + body.length);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, 0x46546c67, true);
    view.setUint32(4, 2, true);
    view.setUint32(8, bytes.length, true);
    view.setUint32(12, body.length, true);
    view.setUint32(16, 0x4e4f534a, true);
    bytes.set(body, 20);
    await user.upload(fileInput(), new File([bytes], 'femur2.glb'));
    await allClean(1);
    await user.upload(fileInput(), jpg('nova.jpg'));
    // The replacement GLB has its own texture too: the question comes again (it was answered for the removed GLB).
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: t('conflict.glb.replace') }));
    await allClean(2);
    expect(screen.getAllByRole('radio').length).toBeGreaterThan(1);
    // The first texture (with areas) cannot be the main one: the teacher picks one without a CSV.
    await user.click(screen.getAllByRole('radio')[1]!);
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/models/m8')).toHaveLength(1));
    const tree = (sent('PUT', '/api/models/m8')[0]!.body as { files: { relatedFiles: { fileSenseType: string }[] } })
      .files;
    expect(tree.relatedFiles.filter((n) => n.fileSenseType === 'MAIN_TEXTURE')).toHaveLength(1);
  });

  it('MAJOR-1 / NIT-1 / NIT-3: a GLB keeping its own texture edits without a main texture; a name-only edit sends no files', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m8/edit'));
    const name = await screen.findByRole('textbox', { name: t('form.name') });
    // No main-texture choice and no "hlavní textura" while the GLB keeps its own look; no error blocks the form.
    expect(screen.queryAllByRole('radio')).toEqual([]);
    expect(screen.getByRole('list', { name: t('form.group.textures') }).textContent).not.toContain(t('file.isMain'));
    expect(
      screen.queryByText(t('check.UNPLACED_CSV_FOR_MAIN_TEXTURE', { file: 'upony.csv' }), { exact: false }),
    ).toBeNull();
    // The background image is shown, but as a background, never as a texture to name.
    expect(screen.getByRole('list', { name: t('form.group.textures') }).textContent).toContain(t('file.background'));
    expect(screen.queryByRole('textbox', { name: t('file.textureName', { name: 'pozadi.jpg' }) })).toBeNull();
    await user.clear(name);
    await user.type(name, 'Femur GLB');
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/models/m8')).toHaveLength(1));
    expect(sent('PUT', '/api/models/m8')[0]!.body).not.toHaveProperty('files');
    expect(sent('POST', '/api/models/m8/impact')).toHaveLength(0);
  });
});

describe('a stored picture replaced in the form names it (replacesUploadId)', () => {
  type Sent = { files?: { relatedFiles: { uploadId: string; replacesUploadId?: string }[] } };
  const replacing = (body: unknown) =>
    ((body as Sent).files?.relatedFiles ?? []).flatMap((n) =>
      n.replacesUploadId ? [[n.uploadId, n.replacesUploadId]] : [],
    );
  async function open() {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    return user;
  }
  async function replaceBy(user: ReturnType<typeof userEvent.setup>, name: string) {
    await user.upload(fileInput(), jpg(name));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.replace') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await allClean(1);
  }
  const save = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/models/m9')).toHaveLength(1));
    return sent('PUT', '/api/models/m9')[0]!.body;
  };

  it('a picture named like the uploaded file is offered, and the preview and the save name the replaced one', async () => {
    const user = await open();
    await replaceBy(user, 'oblasti.jpg');
    const body = await save(user);
    expect(replacing(body)).toEqual([['u-oblasti.jpg', 's-parts1']]);
    expect(replacing(sent('POST', '/api/models/m9/impact')[0]!.body)).toEqual([['u-oblasti.jpg', 's-parts1']]);
  });

  it('a second replacement still names the stored picture; "Odebrat" brings that one back', async () => {
    const user = await open();
    await replaceBy(user, 'oblasti.jpg');
    await replaceBy(user, 'oblasti.jpg');
    expect(await save(user)).toMatchObject({ files: expect.anything() });
    expect(replacing(sent('PUT', '/api/models/m9')[0]!.body)).toEqual([['u-oblasti.jpg', 's-parts1']]);
    cleanup();
    bodies.length = 0;
    const again = await open();
    await replaceBy(again, 'oblasti.jpg');
    await again.click(removeButton('oblasti.jpg'));
    await again.type(screen.getByRole('textbox', { name: t('form.name') }), ' 2');
    expect(await save(again)).not.toHaveProperty('files');
  });

  it('after a save whose publishing failed, the next replacement names the picture that was saved', async () => {
    const user = await open();
    await replaceBy(user, 'oblasti.jpg');
    await user.click(screen.getByRole('button', { name: t('form.publish') }));
    await screen.findByText(t('form.publishFailed.title'));
    // The second upload of the same name gets an id of its own.
    vi.mocked(followOperation).mockResolvedValueOnce({
      reason: 'finished',
      operation: { id: 'chk', kind: 'file-check', state: 'succeeded', created: 'x', result: { uploadId: 'u-second' } },
    } as never);
    await replaceBy(user, 'oblasti.jpg');
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/models/m9')).toHaveLength(2));
    const second = replacing(sent('PUT', '/api/models/m9')[1]!.body);
    expect(second).toEqual([['u-second', 'u-oblasti.jpg']]);
  });
});

describe('after a save the form stays on: what it holds as stored is what the server has', () => {
  const uploadAs = (uploadId: string) =>
    vi.mocked(followOperation).mockResolvedValueOnce({
      reason: 'finished',
      operation: { id: 'chk', kind: 'file-check', state: 'succeeded', created: 'x', result: { uploadId } },
    } as never);
  /** A new file in the place of one in the form, saved; the publishing then fails and the form stays. */
  async function replaceAndSave(file: File) {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    uploadAs('u-new');
    await user.upload(fileInput(), file);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.replace') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await allClean(1);
    await user.click(screen.getByRole('button', { name: t('form.publish') }));
    const anyway = screen.queryByRole('button', { name: t('form.warningsDialog.publish') });
    if (anyway) await user.click(anyway);
    await screen.findByText(t('form.publishFailed.title'));
    return user;
  }
  const uploadIds = (node: { uploadId: string; relatedFiles?: unknown[] }): string[] => [
    node.uploadId,
    ...((node.relatedFiles ?? []) as (typeof node)[]).flatMap(uploadIds),
  ];
  const lastSent = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/models/m9')).toHaveLength(2));
    return uploadIds((sent('PUT', '/api/models/m9')[1]!.body as { files: { uploadId: string } }).files as never);
  };

  it('the preview still shows the sent picture from the file in the browser', async () => {
    const user = await replaceAndSave(jpg('oblasti.jpg'));
    await user.click(screen.getByRole('button', { name: t('form.preview.show') }));
    await screen.findByTestId('viewer');
    await waitFor(() => expect(JSON.stringify(viewer.last?.models)).toContain('blob:test/oblasti.jpg'));
  });

  it('"Odebrat" on a saved new picture does not bring back the released one', async () => {
    const user = await replaceAndSave(jpg('oblasti.jpg'));
    await user.click(removeButton('oblasti.jpg'));
    expect(screen.queryAllByText('femur.1001-parts1')).toEqual([]);
    await user.click(removeButton('femur.1001-parts1.csv'));
    expect(await lastSent(user)).toEqual(['s-obj', 's-main']);
  });

  it('"Odebrat" on a saved new areas file does not bring back the released one', async () => {
    const user = await replaceAndSave(csv('femur.1001-parts1.csv'));
    await user.click(removeButton('femur.1001-parts1.csv'));
    expect(screen.queryAllByText('femur.1001-parts1.csv')).toEqual([]);
    expect(await lastSent(user)).toEqual(['s-obj', 's-main', 's-parts1']);
  });

  it('"Odebrat" on a saved new model file does not bring back the released one', async () => {
    const user = await replaceAndSave(new File([await obj().text()], 'novy.obj'));
    await user.click(removeButton('novy.obj'));
    await user.click(await screen.findByRole('button', { name: t('file.removeModel.remove') }));
    await waitFor(() => expect(screen.queryAllByText('novy.obj')).toEqual([]));
    expect(screen.queryAllByText('femur.obj')).toEqual([]);
  });
});

describe('a save that leaves the form open, or ends unknown', () => {
  type Tree = { uploadId: string; name?: string; fileSenseType: string; relatedFiles?: Tree[] };
  const asStored = (n: Tree): unknown => ({
    id: n.uploadId,
    name: n.name ?? null,
    senseType: n.fileSenseType,
    relatedFiles: (n.relatedFiles ?? []).map(asStored),
  });
  const original = api.getMockImplementation()!;
  /** The server: what it holds after a PUT, and whether it can be reached. */
  let server: {
    tree?: Tree;
    offline: boolean;
    running: boolean;
    /** A processing that runs: a PUT is refused. */
    busy?: boolean;
    /** The request is lost before the server gets it. */
    drop?: boolean;
    /** The next read waits for this. */
    wait?: Promise<void>;
  };
  beforeEach(() => {
    server = { offline: false, running: false };
    api.mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'https://app');
      const method = init?.method ?? 'GET';
      const answer = await original(input, init);
      const body = init?.body ? (JSON.parse(String(init.body)) as { files?: Tree }) : {};
      if (url.pathname === '/api/models/m9/impact' && server.tree && !server.busy) {
        // The released picture is an unknown upload.
        const released = JSON.stringify(body.files).includes('"uploadId":"s-parts1"');
        if (released) return json({ type: 'x', title: 'x', status: 422, code: 'VALIDATION_FAILED', errors: [] }, 422);
      }
      if (url.pathname !== '/api/models/m9') return answer;
      if (method === 'PUT') {
        if (server.drop) throw new TypeError('Failed to fetch');
        if (server.busy) return json({ type: 'x', title: 'x', status: 409, code: 'MODEL_PROCESSING' }, 409);
        const lost = server.offline;
        server.tree = body.files!;
        if (lost) throw new TypeError('Failed to fetch');
        if (server.running) return json({ id: 'proc', kind: 'model-processing', state: 'running', created: 'x' }, 202);
        return answer;
      }
      if (method !== 'GET') return answer;
      if (server.offline) throw new TypeError('Failed to fetch');
      await server.wait;
      if (!server.tree) return answer;
      const processingState = server.busy ? 'processing' : undefined;
      return json({ ...stored, version: 4, model: asStored(server.tree), processingState });
    });
  });
  afterEach(() => void api.mockImplementation(original));

  async function replacePicture() {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.upload(fileInput(), jpg('oblasti.jpg'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.replace') }));
    await allClean(1);
    return user;
  }
  const toasted = (title: string) =>
    waitFor(() => expect(vi.mocked(showToast).mock.calls.map(([toast]) => toast.title)).toContain(title));
  const pressSave = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
  const puts = () => sent('PUT', '/api/models/m9');

  /** A save without an answer whose model cannot be read either. */
  async function saveWithoutAnswer() {
    const user = await replacePicture();
    server.offline = true;
    await pressSave(user);
    await screen.findByText(t('form.left.saveUnknown'));
    server.offline = false;
    return user;
  }

  it('the next save reads what the server holds and goes on over it', async () => {
    const user = await saveWithoutAnswer();
    await user.type(screen.getByRole('textbox', { name: t('form.name') }), ' 2');
    await pressSave(user);
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(JSON.stringify(puts()[1]!.body)).not.toContain('s-parts1');
  });

  it('"Odebrat" after it keeps the removal, says so, and waits for another press', async () => {
    const user = await saveWithoutAnswer();
    await user.click(removeButton('oblasti.jpg'));
    expect(screen.getByText(t('form.saveUnknown.text'))).toBeTruthy();
    await pressSave(user);
    await toasted(t('form.removedSaved.title'));
    expect(screen.queryAllByText('femur.1001-parts1')).toEqual([]);
    expect(screen.queryByText(t('form.saveUnknown.text'))).toBeNull();
    expect(vi.mocked(showToast).mock.calls.at(-1)![0].description).toBe(
      `${t('form.removedSaved.released', { files: 'femur.1001-parts1' })} ${t('form.removedSaved.removed', { files: 'oblasti.jpg' })}`,
    );
    expect(puts()).toHaveLength(1);
    await user.click(removeButton('femur.1001-parts1.csv'));
    // Taken over once: nothing is left to look for.
    expect(await readsBeforeSend(user, 2)).toBe(1); // only the look for the lost save itself
    expect(JSON.stringify(puts()[1]!.body)).not.toContain('s-parts1');
  });

  /** How often the model is read by a press before it sends its save. */
  async function readsBeforeSend(user: ReturnType<typeof userEvent.setup>, sends: number) {
    const from = api.mock.calls.length;
    await pressSave(user);
    await waitFor(() => expect(puts()).toHaveLength(sends));
    const calls = api.mock.calls.slice(from).map(([input, init]) => `${init?.method ?? 'GET'} ${String(input)}`);
    const sent = calls.findIndex((call) => /^PUT .*\/api\/models\/m9$/.test(call));
    return calls.slice(0, sent).filter((call) => /^GET .*\/api\/models\/m9$/.test(call)).length;
  }
  const rename = (user: ReturnType<typeof userEvent.setup>) =>
    user.type(screen.getByRole('textbox', { name: t('form.name') }), ' 2');
  /** A processing whose end the form does not learn. */
  const endUnknown = () =>
    vi.mocked(followOperation).mockResolvedValueOnce({
      reason: 'unreachable',
      operation: { id: 'proc', kind: 'model-processing', state: 'running', created: 'x' },
    } as never);

  it('the own save without an answer is no conflict, even when its take-over could not read', async () => {
    const user = await saveWithoutAnswer();
    const previous = api.getMockImplementation()!;
    let reads = 0;
    api.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/impact'))
        return json(
          {
            type: 'x',
            title: 'x',
            status: 422,
            code: 'VALIDATION_FAILED',
            errors: [{ pointer: '/files', code: 'UPLOAD_UNKNOWN' }],
          },
          422,
        );
      if (url.endsWith('/api/models/m9') && (init?.method ?? 'GET') === 'GET' && reads++ === 0)
        throw new TypeError('Failed to fetch');
      return previous(input, init);
    });
    await rename(user);
    await pressSave(user);
    await screen.findByText(t('form.fileGone.unnamed'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    api.mockImplementation(previous);
  });

  it('a save refused meanwhile does not make the form forget the accepted one', async () => {
    const user = await replacePicture();
    server.running = true;
    endUnknown();
    await pressSave(user);
    await waitFor(() => expect(puts()).toHaveLength(1));
    const sentTree = server.tree;
    server.busy = true;
    await user.click(removeButton('oblasti.jpg'));
    await pressSave(user);
    await waitFor(() => expect(puts()).toHaveLength(2));
    Object.assign(server, { busy: false, running: false, tree: sentTree });
    await pressSave(user);
    await toasted(t('form.removedSaved.title'));
    expect(screen.queryAllByText('femur.1001-parts1')).toEqual([]);
  });

  it('a save without an answer meanwhile does not make the form forget the accepted one', async () => {
    const user = await replacePicture();
    server.running = true;
    endUnknown();
    await pressSave(user);
    await waitFor(() => expect(puts()).toHaveLength(1));
    const sentTree = server.tree;
    Object.assign(server, { busy: true, drop: true });
    await user.click(removeButton('oblasti.jpg'));
    await pressSave(user);
    await screen.findByText(t('form.notSaved.text'));
    Object.assign(server, { busy: false, drop: false, running: false, tree: sentTree });
    await pressSave(user);
    await toasted(t('form.removedSaved.title'));
    expect(screen.queryAllByText('femur.1001-parts1')).toEqual([]);
  });

  it('a processing that still runs is not taken over: after it fails the files are sent again', async () => {
    const user = await replacePicture();
    server.running = true;
    endUnknown();
    await pressSave(user);
    await waitFor(() => expect(puts()).toHaveLength(1));
    server.busy = true;
    await rename(user);
    await pressSave(user);
    await waitFor(() => expect(puts()).toHaveLength(2));
    Object.assign(server, { busy: false, running: false, tree: undefined });
    await pressSave(user);
    await waitFor(() => expect(puts()).toHaveLength(3));
    expect(JSON.stringify(puts()[2]!.body)).toContain('u-oblasti.jpg');
  });

  it('a save the server never got is not taken over', async () => {
    const user = await replacePicture();
    server.drop = true;
    server.offline = true;
    await pressSave(user);
    await screen.findByText(t('form.left.saveUnknown'));
    Object.assign(server, { drop: false, offline: false, busy: true });
    await pressSave(user);
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(JSON.stringify(puts()[1]!.body)).toContain('u-oblasti.jpg');
    // The new picture is still only a replacement: "Odebrat" brings the old one back.
    await user.click(removeButton('oblasti.jpg'));
    expect(screen.queryAllByText('femur.1001-parts1')).not.toEqual([]);
  });

  it('a refused save leaves nothing to look for', async () => {
    const user = await replacePicture();
    server.busy = true;
    await pressSave(user);
    await waitFor(() => expect(puts()).toHaveLength(1));
    await screen.findByText(t('form.saveFailed'));
    expect(await readsBeforeSend(user, 2)).toBe(0);
  });

  it('what blocks a save is looked at again when the press goes on', async () => {
    const user = await saveWithoutAnswer();
    let release = () => undefined as void;
    server.wait = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    await pressSave(user);
    await user.clear(screen.getByRole('textbox', { name: t('form.name') }));
    // Inside act: the refusal takes the focus, which user-event's listeners meet with an act() of their own.
    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(screen.queryByText(t('form.saveUnknown.text'))).toBeNull();
    expect(screen.getByText(t('form.blocked'))).toBeTruthy();
    expect(puts()).toHaveLength(1);
  });

  /** A processing that ends when the test says so. */
  function heldProcessing() {
    server.running = true;
    let end = () => undefined as void;
    vi.mocked(followOperation).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          end = () =>
            resolve({
              reason: 'finished',
              operation: {
                id: 'proc',
                kind: 'model-processing',
                state: 'succeeded',
                created: 'x',
                resource: { type: 'model', id: 'm9' },
              },
            } as never);
        }),
    );
    return () => end();
  }

  it('a finished save leaves nothing to look for', async () => {
    const user = await replacePicture();
    const end = heldProcessing();
    await pressSave(user);
    await waitFor(() => expect(puts()).toHaveLength(1));
    await rename(user);
    end();
    await toasted(t('form.savedEarlier'));
    server.running = false;
    expect(await readsBeforeSend(user, 2)).toBe(0);
  });

  it('a form that was left says nothing about its files', async () => {
    const user = await replacePicture();
    const end = heldProcessing();
    await user.click(screen.getByRole('button', { name: t('form.publish') }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    await user.click(removeButton('oblasti.jpg'));
    act(() => void goTo('/info'));
    const leave = screen.queryByRole('button', { name: t('form.leave.leave') });
    if (leave) await user.click(leave);
    await waitFor(() => expect(screen.queryByRole('textbox', { name: t('form.name') })).toBeNull());
    end();
    // Only the failed publish is news.
    await toasted(t('form.publishFailed.title'));
    expect(vi.mocked(showToast).mock.calls.map(([toast]) => toast.title)).not.toContain(t('form.removedSaved.title'));
  });

  it('"Odebrat" while the save runs stays removed and says so', async () => {
    const user = await replacePicture();
    const end = heldProcessing();
    await pressSave(user);
    await waitFor(() => expect(puts()).toHaveLength(1));
    await user.click(removeButton('oblasti.jpg'));
    end();
    await toasted(t('form.removedSaved.title'));
    expect(screen.queryAllByText('femur.1001-parts1')).toEqual([]);
  });

  it('something typed while the save runs: "Odebrat" then does not bring the released picture back', async () => {
    const user = await replacePicture();
    const end = heldProcessing();
    await pressSave(user);
    await waitFor(() => expect(puts()).toHaveLength(1));
    await user.type(screen.getByRole('textbox', { name: t('form.name') }), ' 2');
    end();
    await toasted(t('form.savedEarlier'));
    await user.click(removeButton('oblasti.jpg'));
    expect(screen.queryAllByText('femur.1001-parts1')).toEqual([]);
  });
});

describe('a file the save names is not the model’s any more', () => {
  type Tree = { uploadId: string; fileSenseType: string; replacesUploadId?: string; relatedFiles?: Tree[] };
  const original = api.getMockImplementation()!;
  /** The server: its version of the model, and why it refuses the files. */
  let server: {
    dialog?: boolean;
    version: number;
    refuse?: 'NOT_CURRENT_TEXTURE' | 'UPLOAD_UNKNOWN' | 'STILL_IN_TREE';
    at: 'impact' | 'PUT';
  };
  beforeEach(() => {
    server = { version: 3, at: 'impact' };
    api.mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'https://app');
      const method = init?.method ?? 'GET';
      const impact = url.pathname === '/api/models/m9/impact';
      const save = url.pathname === '/api/models/m9' && method === 'PUT';
      if (url.pathname === '/api/models/m9' && method === 'GET') return json({ ...stored, version: server.version });
      if (!impact && !save) return original(input, init);
      const body = JSON.parse(String(init!.body)) as { version?: number; files: Tree };
      // The version is checked before the files of a save; a preview knows none.
      if (save && body.version !== server.version)
        return json({ type: 'x', title: 'x', status: 409, code: 'VERSION_CONFLICT' }, 409);
      const at = body.files.relatedFiles!.findIndex((n) => n.replacesUploadId !== undefined);
      if (server.refuse && server.at === (impact ? 'impact' : 'PUT')) {
        const replaces = server.refuse !== 'UPLOAD_UNKNOWN';
        const error = {
          pointer: `/files/relatedFiles/${at}/${replaces ? 'replacesUploadId' : 'uploadId'}`,
          code: replaces ? 'REPLACES_UPLOAD_INVALID' : 'UPLOAD_UNKNOWN',
          ...(replaces ? { params: { reason: server.refuse } } : {}),
        };
        return json({ type: 'x', title: 'x', status: 422, code: 'VALIDATION_FAILED', errors: [error] }, 422);
      }
      const chapters = server.dialog ? [{ chapterId: 'ch-1', name: 'Mozek', links: 1 }] : [];
      return impact ? json({ quizzes: [], chapters, relinked: [], removed: [], added: [] }) : original(input, init);
    });
  });
  afterEach(() => void api.mockImplementation(original));

  async function replaceAndPress() {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.upload(fileInput(), jpg('oblasti.jpg'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.replace') }));
    await allClean(1);
    return user;
  }
  const press = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
  const conflictShown = () => screen.findByRole('alertdialog', { name: t('conflict.title') });

  it.each([
    ['NOT_CURRENT_TEXTURE', 'impact'],
    ['UPLOAD_UNKNOWN', 'impact'],
    ['NOT_CURRENT_TEXTURE', 'PUT'],
  ] as const)('%s from the %s with a newer version is the conflict', async (refuse, at) => {
    const user = await replaceAndPress();
    Object.assign(server, { refuse, at });
    // A newer version by the time the form reads the model: somebody else saved.
    server.version = at === 'impact' ? 4 : 3;
    if (at === 'PUT') {
      const previous = api.getMockImplementation()!;
      api.mockImplementation(async (input, init) => {
        const answer = await previous(input, init);
        if (init?.method === 'PUT') server.version = 4;
        return answer;
      });
    }
    await press(user);
    const dialog = await conflictShown();
    await user.click(within(dialog).getByRole('button', { name: t('conflict.back') }));
    // The author's work stays, and another press asks once more: nothing runs by itself.
    expect(
      screen.getByRole('button', { name: (n) => n.includes('oblasti.jpg') && n.includes(t('file.remove')) }),
    ).toBeTruthy();
    const sends = () =>
      api.mock.calls.filter(
        ([input, init]) =>
          /\/m9(\/impact)?$/.test(String(input)) && init?.method !== undefined && init.method !== 'GET',
      ).length;
    const before = sends();
    await press(user);
    await conflictShown();
    expect(sends()).toBe(before + (at === 'PUT' ? 2 : 1));
  });

  const gone = () => screen.queryByText(t('form.fileGone.text', { files: 'oblasti.jpg' }));
  /** The reads of the model from now on wait for this. */
  function holdReads() {
    let release = () => undefined as void;
    const held = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    const previous = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/models/m9') && (init?.method ?? 'GET') === 'GET') await held;
      return previous(input, init);
    });
    return () => release();
  }

  /**
   * The form is opened while another save is processed: it gets the raised version with the files from before it.
   * `ends` finishes that processing with the files the server has then.
   */
  async function openWhileProcessing() {
    const [main, picture] = stored.model.relatedFiles;
    const added = { ...picture!, id: 's-added', name: 'Přidaný', relatedFiles: [] };
    const state = { processing: true, offline: false, files: stored.model.relatedFiles as unknown[] };
    const previous = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/models/m9') && (init?.method ?? 'GET') === 'GET') {
        if (state.offline) throw new TypeError('Failed to fetch');
        return json({
          ...stored,
          processingState: state.processing ? 'processing' : 'ready',
          model: { ...stored.model, relatedFiles: state.files },
        });
      }
      return previous(input, init);
    });
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.upload(fileInput(), jpg('oblasti.jpg'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.replace') }));
    await allClean(1);
    return {
      user,
      state,
      files: {
        /** The other save replaced the picture of areas and added one. */
        replaced: [main, { ...picture!, id: 's-other' }, added],
        added: [main, picture, added],
      },
    };
  }
  const sends = () =>
    api.mock.calls.filter(([url, init]) => String(url).endsWith('/impact') || init?.method === 'PUT').length;
  const puts = () => api.mock.calls.filter(([, init]) => init?.method === 'PUT').length;

  it.each(['replaced', 'added'] as const)(
    'opened while a save that %s pictures was processed: the conflict, nothing is sent',
    async (what) => {
      const { user, state, files } = await openWhileProcessing();
      Object.assign(state, { processing: false, files: files[what] });
      await press(user);
      await conflictShown();
      expect(sends()).toBe(0);
    },
  );

  it('"Načíst aktuální verzi" then shows what the server holds, also at the same version', async () => {
    const { user, state, files } = await openWhileProcessing();
    Object.assign(state, { processing: false, files: files.added });
    await press(user);
    await user.click(within(await conflictShown()).getByRole('button', { name: t('conflict.reload') }));
    await screen.findByText(t('form.reloaded.title'));
    expect(screen.getAllByText('Přidaný').length).toBeGreaterThan(0);
    expect(screen.queryAllByText('oblasti.jpg')).toEqual([]);
    await user.type(screen.getByRole('textbox', { name: t('form.name') }), ' 2');
    await press(user);
    await waitFor(() => expect(puts()).toBe(1));
  });

  it('opened while processing, which left the files as they were: saved without a question', async () => {
    const { user, state } = await openWhileProcessing();
    state.processing = false;
    await press(user);
    await waitFor(() => expect(puts()).toBe(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it.each(['processing', 'offline'] as const)('opened while processing: nothing is sent while %s', async (why) => {
    const { user, state } = await openWhileProcessing();
    state.processing = why === 'processing';
    state.offline = why === 'offline';
    await press(user);
    await screen.findByText(t('form.saveFailed'));
    if (why === 'processing')
      expect(screen.getByText(problemMessage(i18n, { code: 'MODEL_PROCESSING' }), { exact: false })).toBeTruthy();
    expect(sends()).toBe(0);
  });

  it('opened while processing that ends between the preview and "Uložit i tak": the conflict, no save', async () => {
    const { user, state, files } = await openWhileProcessing();
    state.processing = false;
    server.dialog = true;
    await press(user);
    const save = await screen.findByRole('button', { name: t('form.impact.save') });
    state.files = files.added;
    await user.click(save);
    await conflictShown();
    expect(puts()).toBe(0);
  });

  it('opened while processing: the form’s own save, stored by the time of the send, is no conflict', async () => {
    const { user, state } = await openWhileProcessing();
    state.processing = false;
    type Sent = { uploadId: string; name?: string; fileSenseType: string; relatedFiles?: Sent[] };
    const asStored = (n: Sent): unknown => ({
      id: n.uploadId,
      name: n.name ?? null,
      senseType: n.fileSenseType,
      relatedFiles: (n.relatedFiles ?? []).map(asStored),
    });
    let own: unknown;
    let offline = false;
    /** The reads that still find the save processing; later ones find its files. */
    let processing = 0;
    const previous = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) => {
      const read = String(input).endsWith('/api/models/m9') && (init?.method ?? 'GET') === 'GET';
      if (init?.method === 'PUT' && !own) {
        own = asStored((JSON.parse(String(init.body)) as { files: Sent }).files);
        offline = true;
        throw new TypeError('Failed to fetch');
      }
      if (!read || !own) return previous(input, init);
      if (offline) throw new TypeError('Failed to fetch');
      if (processing-- > 0) return json({ ...stored, processingState: 'processing' });
      return json({ ...stored, model: own });
    });
    await press(user);
    await screen.findByText(t('form.left.saveUnknown'));
    // The processing of the own save ends between the two reads of the next press.
    offline = false;
    processing = 1;
    await press(user);
    await waitFor(() => expect(puts()).toBe(2));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('a draft whose first processing failed has no files and can get new ones', async () => {
    const draft = {
      ...stored,
      processingState: 'processing',
      model: undefined,
      mainTexture: null,
      otherTextures: [],
    };
    const previous = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) =>
      String(input).endsWith('/api/models/m9') && (init?.method ?? 'GET') === 'GET'
        ? json(draft)
        : previous(input, init),
    );
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.upload(fileInput(), [obj()]);
    await allClean(1);
    await press(user);
    await waitFor(() => expect(puts()).toBe(1));
    expect(sends()).toBe(2);
  });

  it('a stored file of the form that is not the model’s any more is the conflict: nothing to upload again', async () => {
    const user = await replaceAndPress();
    const previous = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) =>
      String(input).endsWith('/impact')
        ? json(
            {
              type: 'x',
              title: 'x',
              status: 422,
              code: 'VALIDATION_FAILED',
              errors: [{ pointer: '/files/relatedFiles/0/uploadId', code: 'UPLOAD_UNKNOWN' }],
            },
            422,
          )
        : previous(input, init),
    );
    await press(user);
    await conflictShown();
  });

  it('a model that cannot be read after the refusal gives no advice about the file', async () => {
    const user = await replaceAndPress();
    server.refuse = 'NOT_CURRENT_TEXTURE';
    const previous = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/models/m9') && (init?.method ?? 'GET') === 'GET') throw new TypeError('offline');
      return previous(input, init);
    });
    await press(user);
    await screen.findByText(t('form.saveFailed'));
    expect(gone()).toBeNull();
    expect(screen.queryByText(problemMessage(i18n, { code: 'VALIDATION_FAILED' }), { exact: false })).toBeNull();
  });

  it.each(['impact', 'PUT'] as const)(
    'the buttons wait while the model is read after the %s was refused',
    async (at) => {
      const user = await replaceAndPress();
      // A save refused after the dialog: the preview, during which the buttons wait anyway, is over by then.
      Object.assign(server, { refuse: 'UPLOAD_UNKNOWN', at, dialog: at === 'PUT' });
      const release = holdReads();
      await press(user);
      if (at === 'PUT') await user.click(await screen.findByRole('button', { name: t('form.impact.save') }));
      const readAfter = (sent: (call: (typeof api.mock.calls)[number]) => boolean) => {
        const from = api.mock.calls.findIndex(sent);
        return (
          from >= 0 &&
          api.mock.calls
            .slice(from + 1)
            .some(([url, init]) => String(url).endsWith('/api/models/m9') && (init?.method ?? 'GET') === 'GET')
        );
      };
      await waitFor(() =>
        expect(
          readAfter(([url, init]) => (at === 'PUT' ? init?.method === 'PUT' : String(url).endsWith('/impact'))),
        ).toBe(true),
      );
      await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
      expect(screen.getByRole('button', { name: t('form.publish') })).toHaveProperty('disabled', true);
      release();
      await waitFor(() => expect(gone()).toBeTruthy());
      expect(screen.getByRole('button', { name: t('form.publish') })).toHaveProperty('disabled', false);
    },
  );

  it('a form left while the model is read after the refusal says that nothing was saved', async () => {
    const user = await replaceAndPress();
    server.refuse = 'UPLOAD_UNKNOWN';
    server.version = 4;
    const release = holdReads();
    await press(user);
    await waitFor(() => expect(api.mock.calls.filter(([url]) => String(url).endsWith('/impact'))).toHaveLength(1));
    act(() => void goTo('/info'));
    const leave = screen.queryByRole('button', { name: t('form.leave.leave') });
    if (leave) await user.click(leave);
    await waitFor(() => expect(screen.queryByRole('textbox', { name: t('form.name') })).toBeNull());
    release();
    await waitFor(() =>
      expect(vi.mocked(showToast).mock.calls.map(([toast]) => toast.title)).toContain(t('form.left.notSaved')),
    );
  });

  it('the own publish without an answer before the refusal is no conflict', async () => {
    let published = false;
    let offline = false;
    const previous = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/publish')) {
        offline = true;
        throw new TypeError('Failed to fetch');
      }
      if (url.endsWith('/api/models/m9') && (init?.method ?? 'GET') === 'GET') {
        if (offline) throw new TypeError('Failed to fetch');
        return json(published ? { ...stored, state: 'published', version: 4 } : stored);
      }
      return previous(input, init);
    });
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.click(screen.getByRole('button', { name: t('form.publish') }));
    await screen.findByText(t('form.publishUnknown.title'));
    // It was stored after all.
    Object.assign(server, { refuse: 'UPLOAD_UNKNOWN', version: 4 });
    offline = false;
    published = true;
    await user.upload(fileInput(), jpg('oblasti.jpg'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.replace') }));
    await allClean(1);
    await press(user);
    await waitFor(() => expect(gone()).toBeTruthy());
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('another refusal of a replacement stays what it was', async () => {
    const user = await replaceAndPress();
    Object.assign(server, { refuse: 'STILL_IN_TREE', version: 4 });
    await press(user);
    await screen.findByText(t('form.saveFailed'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it.each(['NOT_CURRENT_TEXTURE', 'UPLOAD_UNKNOWN'] as const)(
    '%s with the same version names the file, not marked fields',
    async (refuse) => {
      const user = await replaceAndPress();
      server.refuse = refuse;
      await press(user);
      expect(await screen.findByText(t('form.fileGone.text', { files: 'oblasti.jpg' }))).toBeTruthy();
      expect(screen.queryByRole('alertdialog')).toBeNull();
    },
  );
});

describe('a picked file that is still being checked (#732)', () => {
  /** Its bytes come when the test lets them. */
  function slow(name: string) {
    const file = jpg(name);
    let arrive!: () => void;
    const held = new Promise<void>((resolve) => (arrive = resolve));
    const slice = file.slice.bind(file);
    Object.defineProperty(file, 'slice', {
      value: (start?: number, end?: number) => ({
        size: file.size,
        arrayBuffer: () => held.then(() => slice(start, end).arrayBuffer()),
      }),
    });
    return { file, arrive };
  }

  async function pick(name: string) {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.type(screen.getByRole('textbox', { name: t('form.name') }), '!');
    const picked = slow(name);
    await user.upload(fileInput(), picked.file);
    return { user, ...picked };
  }
  const save = () => screen.getByRole('button', { name: t('form.saveDraft') }) as HTMLButtonElement;
  const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

  it('is in the list at once; saving and leaving treat it as an upload under way', async () => {
    const { user } = await pick('velka.jpg');
    expect(removeButton('velka.jpg')).toBeTruthy();
    expect(screen.getByText(t('file.status.checking'))).toBeTruthy();
    // Pressing says why not; nothing is sent.
    await user.click(save());
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(sent('PUT', '/api/models/m9')).toHaveLength(0);
    // Only the file is unsaved once the name is back.
    await user.type(screen.getByRole('textbox', { name: t('form.name') }), '{Backspace}');
    expect(reloadAsks()).toBe(true);
    await user.click(removeButton('velka.jpg'));
    expect(screen.queryByText(t('file.status.checking'))).toBeNull();
    expect(reloadAsks()).toBe(false);
    expect(save().disabled).toBe(false);
  });

  it('removing one under check moves the keyboard to the next row', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.upload(fileInput(), [slow('a.jpg').file, slow('b.jpg').file]);
    removeButton('a.jpg').focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(document.activeElement?.textContent).toContain('b.jpg'));
  });

  it('the list of picked files is named only while it holds one', async () => {
    render(remote(i18n, '/models/new'));
    await screen.findByRole('textbox', { name: t('form.name') });
    expect(screen.queryByRole('list', { name: t('form.picked') })).toBeNull();
    await userEvent.setup().upload(fileInput(), slow('a.jpg').file);
    expect(screen.getByRole('list', { name: t('form.picked') })).toBeTruthy();
  });

  it('the keyboard stays on it when the check ends and the row moves to its group', async () => {
    const { arrive } = await pick('velka.jpg');
    removeButton('velka.jpg').focus();
    arrive();
    await waitFor(() => expect(screen.queryByText(t('file.status.checking'))).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(removeButton('velka.jpg')));
  });
});

describe('removing a file', () => {
  const png = () => new File(['x'], 'femur_cevy.gif', { type: 'image/gif' });
  /** An OBJ named .glb: the form reads a model in it and refuses it. */
  const refusedObj = () => new File(['v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'], 'velky.glb');
  const rowOf = (name: string) => removeButton(name).closest('li');

  it('a refused file goes at once, without the dialog, also when it is a model and another model file is chosen', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.upload(fileInput(), [obj(), refusedObj()]);
    await allClean(1);
    await user.click(removeButton('velky.glb'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByText('velky.glb')).toBeNull();
  });

  it('a refused model file goes at once even when it is the only one', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.upload(fileInput(), refusedObj());
    await user.click(removeButton('velky.glb'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(screen.queryByText('velky.glb')).toBeNull());
  });

  it('the focus goes to the next file row, after the last one to "Vybrat soubory"', async () => {
    const user = userEvent.setup({ applyAccept: false });
    render(remote(i18n, '/models/new'));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.upload(fileInput(), [obj(), jpg('a.jpg'), png()]);
    await allClean(2);
    const next = rowOf('femur_cevy.gif');
    await user.click(removeButton('a.jpg'));
    await waitFor(() => expect(document.activeElement).toBe(next));
    await user.click(removeButton('femur_cevy.gif'));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: t('form.drop.button') })),
    );
  });

  it('after the confirmed removal of the model file the focus goes to the next file row', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    const next = rowOf('Povrch');
    await user.click(removeButton('femur.obj'));
    await user.click(await screen.findByRole('button', { name: t('file.removeModel.remove') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(next));
    // React Aria gives the focus back a frame after the dialog closed: it must not take it away.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(document.activeElement).toBe(next);
  });

  it('removing a refused model file keeps the answer about the textures of a GLB', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m8/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.upload(fileInput(), refusedObj());
    await user.click(removeButton('velky.glb'));
    // Still a GLB with its own texture: no main texture to choose.
    expect(screen.queryAllByRole('radio')).toEqual([]);
  });
});

describe('removing a model file the form took: asked unless the server refused it', () => {
  async function pickModel() {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.upload(fileInput(), obj());
    return user;
  }
  const failedCheck = (code: string) =>
    vi.mocked(followOperation).mockResolvedValueOnce({
      reason: 'finished',
      operation: { id: 'chk', kind: 'file-check', state: 'failed', created: 'x', error: { code } },
    } as never);

  it.each([
    ['blocked', 'MALWARE_DETECTED'],
    ['rejected', 'FILE_TYPE_MISMATCH'],
  ] as const)('a %s one goes at once', async (status, code) => {
    failedCheck(code);
    const user = await pickModel();
    await screen.findByText(t(`file.status.${status}`));
    await user.click(removeButton('femur.obj'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(screen.queryByText('femur.obj')).toBeNull());
  });

  it('a file the server could not take is said with the same reason by its row and by the check (#737)', async () => {
    vi.mocked(uploadFile).mockRejectedValueOnce(
      new ApiError({ type: 'x', title: 'x', status: 500, code: 'INTERNAL_ERROR' }),
    );
    await pickModel();
    await screen.findByText(t('file.status.interrupted'));
    const reason = problemMessage(i18n, { code: 'INTERNAL_ERROR' });
    await openList();
    expect(screen.getByText(t('check.FILE_FAILED', { file: 'femur.obj', reason }))).toBeTruthy();
    expect(screen.queryByText(t('check.FILE_INTERRUPTED', { file: 'femur.obj' }))).toBeNull();
  });
  it('a connection too slow for the upload is said so, and the same file can be sent again', async () => {
    const errors = [{ pointer: '/file', code: 'UPLOAD_TOO_SLOW' }];
    vi.mocked(uploadFile).mockRejectedValueOnce(
      new ApiError({ type: 'x', title: 'x', status: 400, code: 'REQUEST_INVALID', errors }),
    );
    await pickModel();
    await screen.findByText(t('file.status.interrupted'));
    const reason = t('file.tooSlow');
    expect(screen.getByText(reason)).toBeTruthy();
    await openList();
    expect(screen.getByText(t('check.FILE_FAILED', { file: 'femur.obj', reason }))).toBeTruthy();
    expect(screen.getByRole('button', { name: (n) => n.startsWith(t('file.retry')) })).toBeTruthy();
  });

  it.each(['IMAGE_BROKEN', 'GLB_NO_GEOMETRY', 'FILE_CORRUPTED', 'CSV_ENCODING'] as const)(
    'the reason the server gives for a refused file is what the row says: %s',
    async (reason) => {
      const error = { code: 'FILE_TYPE_MISMATCH', errors: [{ pointer: '/file', code: reason }] };
      vi.mocked(followOperation).mockResolvedValueOnce({
        reason: 'finished',
        operation: { id: 'chk', kind: 'file-check', state: 'failed', created: 'x', error },
      } as never);
      await pickModel();
      expect((await screen.findAllByText(t(`check.${reason}`, { file: 'femur.obj' }))).length).toBeGreaterThan(0);
    },
  );

  it.each([
    ['uploading', () => vi.mocked(uploadFile).mockReturnValueOnce(new Promise(() => undefined))],
    ['checking', () => vi.mocked(followOperation).mockReturnValueOnce(new Promise(() => undefined))],
    ['interrupted', () => vi.mocked(uploadFile).mockRejectedValueOnce(new TypeError('Failed to fetch'))],
  ] as const)('one that is %s is removed only after the question', async (status, arrange) => {
    arrange();
    const user = await pickModel();
    await screen.findByText(
      status === 'uploading' ? t('file.status.uploading', { percent: 0 }) : t(`file.status.${status}`),
    );
    await user.click(removeButton('femur.obj'));
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
    expect(screen.getByRole('list', { name: t('form.group.model'), hidden: true }).textContent).toContain('femur.obj');
  });
});

describe('#821: the keyboard after a question about an added file', () => {
  async function answer(path: string, file: File, button: string) {
    const user = userEvent.setup();
    render(remote(i18n, path));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.upload(fileInput(), file);
    await user.click(await screen.findByRole('button', { name: button }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // React Aria gives the focus back a frame after the dialog closed: it must not take it from the row.
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  /** The row with the focus, and whether it is of a stored file. */
  const focused = () => {
    const row = document.activeElement!;
    expect(row.tagName).toBe('LI');
    return { text: row.textContent, stored: row.textContent!.includes(t('file.stored')) };
  };

  it.each([
    ['areas file', () => csv('femur.1001-parts1.csv')],
    ['picture', () => jpg('Povrch.jpg')],
    ['model', obj],
  ])('"Nahradit" of the %s: the row of the new file', async (_, file) => {
    const added = file();
    await answer('/models/m9/edit', added, t('conflict.replace'));
    expect(focused()).toMatchObject({ text: expect.stringContaining(added.name), stored: false });
  });

  it.each([
    ['areas file', () => csv('femur.1001-parts1.csv'), 'femur.1001-parts1.csv'],
    ['model', obj, 'femur.obj'],
  ])('"Ponechat" of the %s: the row of the file kept', async (_, file, kept) => {
    await answer('/models/m9/edit', file(), t('conflict.keep'));
    expect(focused()).toMatchObject({ text: expect.stringContaining(kept), stored: true });
  });

  it.each(['conflict.glb.additional', 'conflict.glb.replace'] as const)(
    'a picture beside a GLB with its own textures, answered "%s": its row',
    async (key) => {
      const user = userEvent.setup();
      render(remote(i18n, '/models/new'));
      await screen.findByRole('textbox', { name: t('form.name') });
      await user.upload(fileInput(), [glb(1), jpg('novy.jpg')]);
      await user.click(await screen.findByRole('button', { name: t(key) }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(focused().text).toContain('novy.jpg');
    },
  );

  it.each(['Escape', 'common.close'] as const)(
    '#827: the question about the GLB’s textures closed by %s: the picture is not added, the row of the model',
    async (how) => {
      const user = userEvent.setup();
      render(remote(i18n, '/models/new'));
      await screen.findByRole('textbox', { name: t('form.name') });
      await user.upload(fileInput(), [glb(1), jpg('novy.jpg')]);
      const dialog = await screen.findByRole('dialog');
      if (how === 'Escape') await user.keyboard('{Escape}');
      else await user.click(within(dialog).getByRole('button', { name: t(how) }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(screen.queryByText('novy.jpg')).toBeNull();
      expect(focused().text).toContain('.glb');
      // Nothing was answered: the next picture is asked about again.
      await user.upload(fileInput(), jpg('dalsi.jpg'));
      expect(await screen.findByRole('dialog')).toBeTruthy();
    },
  );
});

describe('#921 a file added under the name of a refused or failed one takes its place', () => {
  const badCsv = (name: string) => new File(['Hlavice bez barvy\n'], name, { type: 'text/csv' });
  const badObj = () => new File(['nic\n'], 'femur.obj');
  const group = (name: string) => screen.queryByRole('list', { name: t(`form.group.${name}`) });
  const names = (list: string) =>
    [...(group(list)?.querySelectorAll('li') ?? [])].map(
      (li) => li.querySelector('span[class*="fileName"]')?.textContent,
    );
  const rowOf = (list: string, name: string) =>
    within(group(list)!)
      .getAllByRole('listitem')
      .find((li) => li.textContent?.includes(name))!;
  const said = (name: string) => screen.queryByText(t('file.tookOverAnnounce', { name }));

  async function open() {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'Femur');
    return user;
  }
  /** The next server check of a file ends refused. */
  const refuseNext = () =>
    vi.mocked(followOperation).mockImplementationOnce(async (id: string) => ({
      reason: 'finished',
      operation: {
        id,
        kind: 'file-check',
        state: 'failed',
        created: 'x',
        error: { code: 'VALIDATION_FAILED', errors: [{ code: 'IMAGE_BROKEN' }] },
      } as never,
    }));
  const breakNext = () => vi.mocked(uploadFile).mockImplementationOnce(() => Promise.reject(new Error('net')));
  const noQuestion = () => expect(screen.queryByRole('dialog')).toBeNull();
  const tree = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('POST', '/api/models')).toHaveLength(1));
    return (sent('POST', '/api/models')[0]!.body as { files: Node }).files;
  };

  it('a CSV the browser refused: the corrected one (other case and Unicode form) goes to its texture, and is said', async () => {
    const user = await open();
    await user.upload(fileInput(), [
      obj(),
      jpg('povrch.jpg'),
      jpg('\u010d\u00e1sti.jpg'.normalize('NFD')),
      badCsv('\u010d\u00e1sti.csv'),
    ]);
    await allClean(3);
    expect(names('invalid')).toEqual(['\u010d\u00e1sti.csv']);
    expect(said('\u010d\u00e1sti.csv')).toBeNull();
    const corrected = '\u010d\u00e1sti.CSV'.normalize('NFD');
    await user.upload(fileInput(), csv(corrected));
    await allClean(4);
    noQuestion();
    expect(group('invalid')).toBeNull();
    expect(names('areas')).toEqual([corrected]);
    expect(rowOf('areas', corrected).textContent).toContain(t('file.tookOver'));
    expect(said(corrected)!.closest('[role="status"]')).not.toBeNull();
    expect((await tree(user)).relatedFiles![1]!.relatedFiles).toHaveLength(1);
  });

  it('a model file the browser refused, then one the server refused and one broken off: each gives way', async () => {
    const user = await open();
    await user.upload(fileInput(), badObj());
    await waitFor(() => expect(names('invalid')).toEqual(['femur.obj']));
    refuseNext();
    await user.upload(fileInput(), obj());
    await screen.findByText(t('file.status.rejected'));
    expect(group('invalid')).toBeNull();
    breakNext();
    await user.upload(fileInput(), obj());
    await screen.findByText(t('file.status.interrupted'));
    noQuestion();
    expect(names('model')).toEqual(['femur.obj']);
    await user.upload(fileInput(), obj());
    await allClean(1);
    noQuestion();
    expect(names('model')).toEqual(['femur.obj']);
    expect(screen.queryByText(t('file.status.interrupted'))).toBeNull();
  });

  it('a texture the server refused: the new one takes its row and keeps the name typed for it; it stays the main one', async () => {
    const user = await open();
    await user.upload(fileInput(), obj());
    refuseNext();
    await user.upload(fileInput(), [jpg('a.jpg'), jpg('b.jpg')]);
    await allClean(2);
    const label = screen.getByRole('textbox', { name: t('file.textureName', { name: 'a.jpg' }) });
    await user.clear(label);
    await user.type(label, 'Povrch kosti');
    await user.upload(fileInput(), jpg('a.jpg'));
    await allClean(3);
    noQuestion();
    expect(names('textures')).toEqual(['a.jpg', 'b.jpg']);
    expect((mainRadio('a.jpg') as HTMLInputElement).checked).toBe(true);
    expect((await tree(user)).relatedFiles![0]).toMatchObject({ name: 'Povrch kosti', fileSenseType: 'MAIN_TEXTURE' });
  });

  it('the new file refused too: one row, its own reason only', async () => {
    const user = await open();
    await user.upload(fileInput(), badCsv('a.csv'));
    await waitFor(() => expect(names('invalid')).toEqual(['a.csv']));
    await user.upload(fileInput(), new File([], 'a.csv'));
    await waitFor(() => expect(said('a.csv')).not.toBeNull());
    expect(names('invalid')).toEqual(['a.csv']);
    const alerts = screen.getAllByRole('alert').map((a) => a.textContent);
    expect(alerts).toEqual([t('check.FILE_EMPTY', { file: 'a.csv' })]);
  });

  it('several at once: the ones of a refused name replace, the others are added', async () => {
    const user = await open();
    await user.upload(fileInput(), [badObj(), jpg('povrch.jpg'), badCsv('b.csv')]);
    await allClean(1);
    await user.upload(fileInput(), [csv('b.csv'), jpg('b.jpg'), obj()]);
    await allClean(4);
    noQuestion();
    expect(group('invalid')).toBeNull();
    expect([names('model'), names('textures'), names('areas')]).toEqual([
      ['femur.obj'],
      ['povrch.jpg', 'b.jpg'],
      ['b.csv'],
    ]);
  });

  it('an accepted file next to a refused one of its name stays: it is asked about, and keeping it changes nothing', async () => {
    const user = await open();
    await user.upload(fileInput(), csv('a.csv'));
    await allClean(1);
    await user.upload(fileInput(), badCsv('a.csv'));
    await waitFor(() => expect(names('invalid')).toEqual(['a.csv']));
    noQuestion();
    await user.upload(fileInput(), csv('a.csv'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.keep') }));
    expect([names('areas'), names('invalid')]).toEqual([['a.csv'], ['a.csv']]);
    await user.upload(fileInput(), csv('a.csv'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.replace') }));
    await allClean(1);
    expect(names('areas')).toEqual(['a.csv']);
    expect(group('invalid')).toBeNull();
  });

  it('the keyboard on the refused row goes to the new one', async () => {
    const user = await open();
    await user.upload(fileInput(), badCsv('a.csv'));
    await waitFor(() => expect(names('invalid')).toEqual(['a.csv']));
    act(() => removeButton('a.csv').focus());
    // A drop: the focus stays where it is until the row is exchanged.
    fireEvent.change(fileInput(), { target: { files: [csv('a.csv')] } });
    await allClean(1);
    await waitFor(() => expect(document.activeElement).toBe(rowOf('areas', 'a.csv')));
  });

  it('a late report of the replaced upload does not touch the new file', async () => {
    const user = await open();
    let report: ((sent: number, total: number) => void) | undefined;
    vi.mocked(uploadFile).mockImplementationOnce(async (options) => {
      report = options.onProgress;
      throw new Error('net');
    });
    await user.upload(fileInput(), obj());
    await screen.findByText(t('file.status.interrupted'));
    await user.upload(fileInput(), obj());
    await allClean(1);
    act(() => report!(1, 2));
    expect(screen.getAllByText(t('file.status.clean'))).toHaveLength(1);
    expect(names('model')).toEqual(['femur.obj']);
  });

  it('the answer about a GLB own texture, given next to a refused model file, holds for the corrected one', async () => {
    const user = await open();
    refuseNext();
    await user.upload(fileInput(), glb(1));
    await screen.findByText(t('file.status.rejected'));
    await user.upload(fileInput(), jpg('a.jpg'));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.glb.additional') }),
    );
    await user.upload(fileInput(), glb(1));
    await allClean(2);
    noQuestion();
    expect((await tree(user)).relatedFiles!.map((n) => n.fileSenseType)).toEqual(['OTHER_TEXTURE']);
  });

  it.each([
    ['empty', new File([], 'femur.glb')],
    ['garbage', new File(['nic'], 'femur.glb')],
  ])('the answer about a GLB own texture holds through an %s second try', async (_, broken) => {
    const user = await open();
    breakNext();
    await user.upload(fileInput(), glb(1));
    await screen.findByText(t('file.status.interrupted'));
    await user.upload(fileInput(), jpg('a.jpg'));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.glb.additional') }),
    );
    await user.upload(fileInput(), broken);
    await waitFor(() => expect(names('invalid')).toEqual(['femur.glb']));
    await user.upload(fileInput(), broken);
    await waitFor(() => expect(names('invalid')).toEqual(['femur.glb']));
    await user.upload(fileInput(), glb(1));
    await allClean(2);
    noQuestion();
    expect((await tree(user)).relatedFiles!.map((n) => n.fileSenseType)).toEqual(['OTHER_TEXTURE']);
  });

  it('a stored main texture: its refused replacement, then a broken one, is not the main one and adds no finding', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    refuseNext();
    await user.upload(fileInput(), jpg('Povrch.jpg'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.replace') }));
    await screen.findByText(t('file.status.rejected'));
    const errors = () => screen.getAllByText(t('check.error'));
    const own = () => [rowOf('textures', 'Povrch.jpg').textContent, errors().length];
    await openList();
    expect(own()).toEqual([expect.not.stringContaining(t('file.isMain')), 1]);
    await user.upload(fileInput(), new File([], 'Povrch.jpg'));
    await waitFor(() => expect(names('invalid')).toEqual(['Povrch.jpg']));
    expect(rowOf('invalid', 'Povrch.jpg').textContent).not.toContain(t('file.isMain'));
    expect(errors()).toHaveLength(1);
    // The corrected one takes the place of the stored main texture.
    await user.upload(fileInput(), jpg('Povrch.jpg'));
    await allClean(1);
    expect((mainRadio('Povrch.jpg') as HTMLInputElement).checked).toBe(true);
    await user.upload(fileInput(), new File([], 'other.jpg'));
    await user.click(removeButton('Povrch.jpg'));
    expect((mainRadio('Povrch') as HTMLInputElement).checked).toBe(true);
  });

  it('a refused replacement of a stored texture, corrected: still the replacement of the stored one', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    refuseNext();
    await user.upload(fileInput(), jpg('femur.1001-parts1.jpg'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('conflict.replace') }));
    await screen.findByText(t('file.status.rejected'));
    await user.upload(fileInput(), jpg('femur.1001-parts1.jpg'));
    await allClean(1);
    noQuestion();
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('PUT', '/api/models/m9')).toHaveLength(1));
    const files = (sent('PUT', '/api/models/m9')[0]!.body as { files: { relatedFiles: object[] } }).files;
    expect(files.relatedFiles[1]).toMatchObject({
      replacesUploadId: 's-parts1',
      relatedFiles: [{ uploadId: 's-csv1' }],
    });
  });
});
