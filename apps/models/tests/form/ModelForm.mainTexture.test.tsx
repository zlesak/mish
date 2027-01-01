// @vitest-environment jsdom
// #795: the main texture the teacher chose follows its file through "Nahradit" – in the radio buttons, in the row's
// "hlavní textura" and in the tree that is saved.
import { cleanup, configure, getConfig, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { followOperation, uploadFile, type StreamEnd } from '@mish/api-client';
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

/** A stored model whose main texture is not its first one. */
const stored = {
  id: 'm7',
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
      { id: 's-rez', name: 'Řez', senseType: 'OTHER_TEXTURE', size: 1024, relatedFiles: [] },
      { id: 's-main', name: 'Povrch', senseType: 'MAIN_TEXTURE', size: 2048, relatedFiles: [] },
    ],
  },
  mainTexture: { id: 's-main', name: 'Povrch', textureFileId: 's-main' },
  otherTextures: [{ id: 's-rez', name: 'Řez', textureFileId: 's-rez' }],
};

interface Node {
  uploadId: string;
  fileSenseType: string;
  replacesUploadId?: string;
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
  if (url.pathname === '/api/models/m7') return json(stored);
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

/** Names whose next check is refused. */
const refuse = new Set<string>();
beforeEach(() => {
  saved = null;
  refuse.clear();
  vi.stubGlobal('fetch', api);
  vi.mocked(followOperation).mockImplementation(async (id: string) => {
    const [, name, n] = /^chk-(.*)-(\d+)$/.exec(id)!;
    const refused = refuse.delete(name!);
    // Each upload its own id, so that a file and its replacement differ.
    return {
      reason: 'finished',
      operation: {
        id,
        kind: 'file-check',
        state: refused ? 'failed' : 'succeeded',
        created: 'x',
        ...(refused ? { error: { code: 'MALWARE_DETECTED' } } : { result: { uploadId: `u-${name}-${n}` } }),
      },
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
const obj = () => new File(['v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nf 1/1 2/1 3/1\n'], 'femur.obj');
const fileInput = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
const clean = async (count: number) =>
  waitFor(() => expect(screen.getAllByText(t('file.status.clean'))).toHaveLength(count));
const radio = (name: string) =>
  screen.getByRole<HTMLInputElement>('radio', { name: `${t('file.mainChoice')} ${name}` });
const checked = () => screen.getAllByRole<HTMLInputElement>('radio').filter((r) => r.checked);
const rowOf = (element: HTMLElement) => element.closest('li')!;
const removeButton = (name: string) =>
  screen.getByRole('button', {
    name: (accessible) => accessible.replace(/\s/g, '') === `${t('file.remove')}${name}`.replace(/\s/g, ''),
  });

type User = ReturnType<typeof userEvent.setup>;
async function replace(user: User, file: File) {
  await user.upload(fileInput(), file);
  await user.click(await screen.findByRole('button', { name: t('conflict.replace') }));
}
async function newModel() {
  const user = userEvent.setup();
  render(remote(i18n, '/models/new'));
  await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'Femur');
  await user.upload(fileInput(), [obj(), jpg('a.jpg'), jpg('b.jpg')]);
  await clean(3);
  await user.click(radio('b.jpg'));
  return user;
}
async function editModel() {
  const user = userEvent.setup();
  render(remote(i18n, '/models/m7/edit'));
  await screen.findByRole('textbox', { name: t('form.name') });
  return user;
}
async function save(user: User, button = 'form.saveDraft') {
  await user.click(screen.getByRole('button', { name: t(button) }));
  await waitFor(() => expect(saved).not.toBeNull());
  return saved!.relatedFiles;
}
const mainOf = (nodes: Node[]) => nodes.filter((n) => n.fileSenseType === 'MAIN_TEXTURE');

/** The findings are listed only when asked (CH-059). */
const openList = async () => {
  const toggle = await screen.findByRole('button', { name: t('check.list') });
  if (toggle.getAttribute('aria-expanded') === 'false') await userEvent.click(toggle);
};

describe('#795 the chosen main texture follows its replacement', () => {
  it('a new model: the radio, the row and the saved tree', async () => {
    const user = await newModel();
    await replace(user, jpg('b.jpg'));
    await clean(3);
    expect(checked()).toEqual([radio('b.jpg')]);
    expect(rowOf(radio('b.jpg')).textContent).toContain(t('file.isMain'));
    expect(mainOf(await save(user))[0]!.uploadId).toMatch(/^u-b\.jpg-/);
  });

  it('through several replacements', async () => {
    const user = await newModel();
    await replace(user, jpg('b.jpg'));
    await clean(3);
    await replace(user, jpg('b.jpg'));
    await clean(3);
    expect(checked()).toEqual([radio('b.jpg')]);
    expect(mainOf(await save(user))[0]!.uploadId).toMatch(/^u-b\.jpg-/);
  });

  it('a stored model: the stored main texture that is not the first one, nothing chosen', async () => {
    const user = await editModel();
    await replace(user, jpg('Povrch.jpg'));
    await clean(1);
    expect(checked()).toEqual([radio('Povrch.jpg')]);
    const nodes = await save(user, 'form.saveDraft');
    expect(mainOf(nodes).map((n) => [n.uploadId.startsWith('u-Povrch.jpg-'), n.replacesUploadId])).toEqual([
      [true, 's-main'],
    ]);
  });

  it('a stored model: a chosen stored texture, replaced', async () => {
    const user = await editModel();
    await user.click(radio('Řez'));
    await replace(user, jpg('Řez.jpg'));
    await clean(1);
    expect(checked()).toEqual([radio('Řez.jpg')]);
    expect(mainOf(await save(user, 'form.saveDraft'))[0]!.replacesUploadId).toBe('s-rez');
  });

  it('a chosen replacement taken back ("Odebrat") leaves the choice to the stored file that returns', async () => {
    const user = await editModel();
    await replace(user, jpg('Řez.jpg'));
    await clean(1);
    await user.click(radio('Řez.jpg'));
    await user.click(removeButton('Řez.jpg'));
    expect(checked()).toEqual([radio('Řez')]);
  });

  it('a refused replacement: an error holds the save; taking it away, the stored file has the choice again', async () => {
    const user = await editModel();
    await user.click(radio('Řez'));
    refuse.add('Řez.jpg');
    await replace(user, jpg('Řez.jpg'));
    await openList();
    await screen.findAllByRole('link', { name: t('check.goToFile') });
    await user.click(removeButton('Řez.jpg'));
    expect(checked()).toEqual([radio('Řez')]);
  });

  it('an interrupted replacement keeps the choice and takes it through "Zkusit znovu"', async () => {
    const user = await newModel();
    vi.mocked(uploadFile).mockRejectedValueOnce(new Error('offline'));
    await replace(user, jpg('b.jpg'));
    const retry = await screen.findByRole('button', { name: (n) => n.startsWith(t('file.retry')) });
    expect(checked()).toEqual([radio('b.jpg')]);
    await user.click(retry);
    await clean(3);
    expect(checked()).toEqual([radio('b.jpg')]);
    expect(mainOf(await save(user))[0]!.uploadId).toMatch(/^u-b\.jpg-/);
  });

  it('a refused replacement of a new file: it keeps the choice until taken away, then the first picture has it', async () => {
    const user = await newModel();
    refuse.add('b.jpg');
    await replace(user, jpg('b.jpg'));
    await openList();
    await screen.findAllByRole('link', { name: t('check.goToFile') });
    expect(checked()).toEqual([radio('b.jpg')]);
    await user.click(removeButton('b.jpg'));
    // One picture left: no radio to choose with, the row says it.
    await waitFor(() => expect(screen.queryAllByRole('radio')).toEqual([]));
    expect(screen.getByText(t('file.isMain'), { exact: false }).closest('li')!.textContent).toContain('a.jpg');
  });

  it('the stored main texture replaced twice stays the main one; a choice of another one wins over it', async () => {
    const user = await editModel();
    await replace(user, jpg('Povrch.jpg'));
    await clean(1);
    await replace(user, jpg('Povrch.jpg'));
    await clean(1);
    expect(checked()).toEqual([radio('Povrch.jpg')]);
    await user.click(radio('Řez'));
    await replace(user, jpg('Povrch.jpg'));
    await clean(1);
    expect(checked()).toEqual([radio('Řez')]);
    const nodes = await save(user, 'form.saveDraft');
    expect(mainOf(nodes).map((n) => n.uploadId)).toEqual(['s-rez']);
  });

  it('a chosen replacement taken back leaves the choice with the returning file though it is not the default', async () => {
    const user = await editModel();
    await replace(user, jpg('Řez.jpg'));
    await clean(1);
    await user.click(radio('Řez.jpg'));
    await replace(user, jpg('Řez.jpg'));
    await clean(1);
    await user.click(removeButton('Řez.jpg'));
    await waitFor(() => expect(checked()).toEqual([radio('Řez')]));
  });
});
