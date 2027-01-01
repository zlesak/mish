// @vitest-environment jsdom
// #805: the answer about a GLB's own texture ("Přidat jako další texturu") holds when the model file is replaced by one
// that has a texture of its own; without one the pictures are textures as beside an OBJ, and the form says what to do.
import { cleanup, configure, getConfig, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { followOperation, type StreamEnd } from '@mish/api-client';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';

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
    followOperation: vi.fn(),
  };
});

/** A stored GLB that kept its own texture, with an areas texture. */
const stored = {
  id: 'm8',
  name: 'Femur',
  state: 'draft',
  processingState: 'ready',
  ownerId: 'alice-sub',
  version: 3,
  model: {
    id: 's-glb',
    name: 'femur.glb',
    senseType: 'MODEL',
    size: 4096,
    relatedFiles: [
      {
        id: 's-upony',
        name: 'upony',
        senseType: 'OTHER_TEXTURE',
        size: 1024,
        relatedFiles: [{ id: 's-csv', name: 'upony.csv', senseType: 'CSV_FILE', size: 40 }],
      },
    ],
  },
  mainTexture: null,
  otherTextures: [{ id: 's-upony', name: 'upony', textureFileId: 's-upony', csvContent: '#ff0000;Úpon\n' }],
};

/** A stored GLB with a main texture. */
const withMain = {
  ...stored,
  id: 'm9',
  model: {
    id: 's-glb',
    name: 'femur.glb',
    senseType: 'MODEL',
    size: 4096,
    relatedFiles: [{ id: 's-main', name: 'Povrch', senseType: 'MAIN_TEXTURE', size: 1024, relatedFiles: [] }],
  },
  mainTexture: { id: 's-main', name: 'Povrch', textureFileId: 's-main' },
  otherTextures: [],
};

interface Node {
  uploadId: string;
  fileSenseType: string;
  relatedFiles: Node[];
}
let saved: Node | null = null;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const api = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  if (init?.method === 'POST' && url.pathname.endsWith('/impact'))
    return json({ quizzes: [], chapters: [], relinked: [], removed: [], added: [] });
  if (init?.method === 'POST' || init?.method === 'PUT') {
    saved = (JSON.parse(String(init.body)) as { files: Node }).files;
    return json({ id: 'p', kind: 'model-processing', state: 'succeeded', created: 'x' }, 202);
  }
  if (url.pathname === '/api/models/m8') return json(stored);
  if (url.pathname === '/api/models/m9') return json(withMain);
  return json({ type: 'x', title: 'x', status: 404, code: 'NOT_FOUND' }, 404);
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  const previous = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: 30_000 });
  try {
    await Promise.all([import('@mish/ui/dialog'), import('../../src/form/ModelForm')]);
  } finally {
    configure({ asyncUtilTimeout: previous });
  }
}, 60_000);

beforeEach(() => {
  saved = null;
  vi.stubGlobal('fetch', api);
  vi.mocked(followOperation).mockImplementation(async (id: string) => {
    const [, name, n] = /^chk-(.*)-(\d+)$/.exec(id)!;
    return {
      reason: 'finished',
      operation: { id, kind: 'file-check', state: 'succeeded', created: 'x', result: { uploadId: `u-${name}-${n}` } },
    } as unknown as StreamEnd;
  });
});
afterEach(() => cleanup());

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`models:${key}`, values);
const JPEG = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0, 64, 0, 64, 0x01, 0x01, 0x11, 0x00,
  0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x12, 0xff, 0xd9,
]);
const jpg = (name: string) => new File([JPEG], name, { type: 'image/jpeg' });
const csv = (name: string) => new File(['#ff0000;Hlavice\n'], name, { type: 'text/csv' });
const obj = (name: string) => new File(['v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nf 1/1 2/1 3/1\n'], name);
/** A GLB with `images` textures of its own, from its JSON chunk alone. */
const glb = (name: string, images = 1) => {
  const chunk = JSON.stringify({
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ count: 3 }],
    ...(images ? { images: Array(images).fill({ uri: 'x' }) } : {}),
  });
  const body = new TextEncoder().encode(chunk.padEnd(Math.ceil(chunk.length / 4) * 4, ' '));
  const bytes = new Uint8Array(20 + body.length);
  const view = new DataView(bytes.buffer);
  [0x46546c67, 2, bytes.length, body.length, 0x4e4f534a].forEach((word, i) => view.setUint32(i * 4, word, true));
  bytes.set(body, 20);
  return new File([bytes], name);
};
const fileInput = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
const clean = async (count: number) =>
  waitFor(() => expect(screen.getAllByText(t('file.status.clean'))).toHaveLength(count));
const radios = () => screen.queryAllByRole('radio');
const areasOnMain = () =>
  screen.queryByText(t('check.UNPLACED_CSV_FOR_MAIN_TEXTURE', { file: 'upony.csv' }), { exact: false });

const removeButton = (file: string) =>
  screen.getByRole('button', {
    name: (name) => name.replace(/\s/g, '') === `${t('file.remove')}${file}`.replace(/\s/g, ''),
  });

type User = ReturnType<typeof userEvent.setup>;
async function replace(user: User, file: File) {
  await user.upload(fileInput(), file);
  await user.click(await screen.findByRole('button', { name: t('conflict.replace') }));
}
/** A GLB with its own texture and two more textures, one with areas. */
async function newModel(answer: 'additional' | 'replace' = 'additional') {
  const user = userEvent.setup();
  render(remote(i18n, '/models/new'));
  await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'Femur');
  await user.upload(fileInput(), glb('femur.glb'));
  await clean(1);
  await user.upload(fileInput(), jpg('upony.jpg'));
  await user.click(await screen.findByRole('button', { name: t(`conflict.glb.${answer}`) }));
  await clean(2);
  if (answer === 'additional') {
    await user.upload(fileInput(), [csv('upony.csv'), jpg('svaly.jpg')]);
    await clean(4);
  }
  return user;
}
async function save(user: User, button = 'form.saveDraft') {
  await user.click(screen.getByRole('button', { name: t(button) }));
  await waitFor(() => expect(saved).not.toBeNull());
  return saved!.relatedFiles.map((n) => n.fileSenseType);
}
const others = ['OTHER_TEXTURE', 'OTHER_TEXTURE'];

/** The findings are listed only when asked (CH-059). */
const openList = async () => {
  const toggle = await screen.findByRole('button', { name: t('check.list') });
  if (toggle.getAttribute('aria-expanded') === 'false') await userEvent.click(toggle);
};

describe('#805 a replaced GLB', () => {
  it('with a texture of its own keeps "Přidat jako další texturu": no main texture, and it saves', async () => {
    const user = await newModel();
    await replace(user, glb('novy.glb'));
    await clean(4);
    expect(radios()).toEqual([]);
    expect(areasOnMain()).toBeNull();
    expect(await save(user)).toEqual(others);
  });

  it('keeps an answer given after the model was already replaced once', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'Femur');
    await user.upload(fileInput(), glb('femur.glb'));
    await clean(1);
    await replace(user, glb('druhy.glb'));
    await clean(1);
    await user.upload(fileInput(), jpg('upony.jpg'));
    await user.click(await screen.findByRole('button', { name: t('conflict.glb.additional') }));
    await clean(2);
    await user.upload(fileInput(), [csv('upony.csv'), jpg('svaly.jpg')]);
    await clean(4);
    await replace(user, glb('treti.glb'));
    await clean(4);
    expect(radios()).toEqual([]);
    expect(await save(user)).toEqual(others);
  });

  it('keeps the answer "Nahradit" too: another picture asks nothing', async () => {
    const user = await newModel('replace');
    await replace(user, glb('novy.glb'));
    await clean(2);
    await user.upload(fileInput(), jpg('svaly.jpg'));
    await clean(3);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    ['a GLB without a texture', () => glb('novy.glb', 0)],
    ['an OBJ', () => obj('novy.obj')],
  ])('by %s: the first picture is the main one, and the form says what to do with its areas', async (_name, file) => {
    const user = await newModel();
    await replace(user, file());
    await clean(4);
    expect(radios()).toHaveLength(2);
    await openList();
    expect(areasOnMain()).toBeTruthy();
    expect(areasOnMain()!.textContent).toContain('jako hlavní jiný obrázek');
    await user.click(screen.getByRole<HTMLInputElement>('radio', { name: `${t('file.mainChoice')} svaly.jpg` }));
    expect(areasOnMain()).toBeNull();
    expect(await save(user)).toEqual(['MAIN_TEXTURE', 'OTHER_TEXTURE']);
  });

  it.each([
    ['an OBJ', () => obj('mezi.obj')],
    ['a GLB without a texture', () => glb('mezi.glb', 0)],
  ])('by %s and then by a GLB with a texture: the answer is back', async (_name, between) => {
    const user = await newModel();
    await replace(user, between());
    await clean(4);
    await replace(user, glb('novy.glb'));
    await clean(4);
    expect(radios()).toEqual([]);
    expect(await save(user)).toEqual(others);
  });

  async function editModel() {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m8/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.upload(fileInput(), jpg('svaly.jpg'));
    await clean(1);
    return user;
  }

  it('of a stored model with a main texture, taken back after answers about its successors: that one is main again', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    await replace(user, glb('druhy.glb'));
    await clean(1);
    await user.upload(fileInput(), jpg('svaly.jpg'));
    await user.click(await screen.findByRole('button', { name: t('conflict.glb.additional') }));
    await clean(2);
    await replace(user, glb('treti.glb'));
    await clean(2);
    await user.click(removeButton('treti.glb'));
    await user.click(await screen.findByRole('button', { name: t('file.removeModel.remove') }));
    expect(await save(user, 'form.saveDraft')).toEqual(['MAIN_TEXTURE', 'OTHER_TEXTURE']);
  });

  it('of a stored model keeps its own texture kept', async () => {
    const user = await editModel();
    await replace(user, glb('novy.glb'));
    await clean(2);
    expect(radios()).toEqual([]);
    expect(await save(user, 'form.saveDraft')).toEqual(others);
  });

  it.each([
    ['a GLB', () => glb('novy.glb')],
    ['an OBJ', () => obj('novy.obj')],
  ])('of a stored model by %s, taken back ("Odebrat"): as before', async (_name, file) => {
    const user = await editModel();
    await replace(user, file());
    await clean(2);
    await user.click(
      screen.getByRole('button', {
        name: (name) => name.replace(/\s/g, '') === `${t('file.remove')}${file().name}`.replace(/\s/g, ''),
      }),
    );
    const confirm = await screen.findByRole('button', { name: t('file.removeModel.remove') });
    await user.click(confirm);
    await waitFor(() =>
      expect(screen.getByRole('list', { name: t('form.group.model') }).textContent).toContain('femur.glb'),
    );
    expect(radios()).toEqual([]);
    expect(await save(user, 'form.saveDraft')).toEqual(others);
  });
});
