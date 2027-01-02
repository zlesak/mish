// @vitest-environment jsdom
// #795: the preview of the model form in the real form over a fake API. Once open it stays while files are added,
// uploaded, checked, refused or replaced: the viewer is not built again, keeps the chosen texture and gets only checked
// files.
import { act, cleanup, configure, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { followOperation, type StreamEnd } from '@mish/api-client';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';
import { afterSave, previewFiles, previewOf, textureViewId, type FileEntry } from '../../src/form/files';

vi.mock('@mish/api-client', async (original) => {
  const actual = await original<typeof import('@mish/api-client')>();
  let n = 0;
  return {
    ...actual,
    uploadFile: vi.fn(async ({ fileName }: { fileName: string }) => ({
      id: `chk-${fileName}-${++n}`,
      kind: 'file-check' as const,
      state: 'running',
      created: 'x',
    })),
    followOperation: vi.fn(),
  };
});

interface Shown {
  models: { url: string; mainTextureUrl: string | null; textures: { id: string; url: string }[] }[];
  textures: { id: string | null; label: string }[];
  activeTextureId: string | null;
  onTextureChange: (id: string | null) => void;
}
const viewer = vi.hoisted(() => ({ last: null as unknown, built: 0 }));
vi.mock('@mish/3d-viewer', async (original) => {
  const actual = await original<typeof import('@mish/3d-viewer')>();
  return {
    ...actual,
    ModelViewer: (props: unknown) => {
      viewer.last = props;
      useEffect(() => {
        viewer.built++;
      }, []);
      return (
        <div data-testid="viewer" tabIndex={0}>
          scéna
        </div>
      );
    },
  };
});

/** The check of a file: `held` names wait for {@link release}, which may refuse them. */
const held = new Map<string, ((code?: string) => void) | null>();
const answer = (id: string, code?: string) =>
  ({
    reason: 'finished' as const,
    operation: {
      id,
      kind: 'file-check' as const,
      state: code ? ('failed' as const) : ('succeeded' as const),
      created: 'x',
      ...(code ? { error: { code } } : { result: { uploadId: `u-${id.replace(/^chk-/, '')}` } }),
    },
  }) as unknown as StreamEnd;
const hold = (name: string) => held.set(name, null);
async function release(name: string, code?: string) {
  await waitFor(() => expect(held.get(name)).toBeTypeOf('function'));
  await act(async () => held.get(name)!(code));
}

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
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

let made = 0;
beforeEach(() => {
  viewer.last = null;
  viewer.built = 0;
  held.clear();
  // Each File its own URL, so that a new file under an old name shows.
  vi.stubGlobal(
    'URL',
    Object.assign(URL, {
      createObjectURL: (b: Blob) => `blob:test/${(b as File).name}/${++made}`,
      revokeObjectURL: () => undefined,
    }),
  );
  vi.mocked(followOperation).mockImplementation(async (id: string) => {
    const name = id.replace(/^chk-/, '').replace(/-\d+$/, '');
    if (!held.has(name)) return answer(id);
    return new Promise((resolve) =>
      held.set(name, (code) => {
        held.delete(name);
        resolve(answer(id, code));
      }),
    );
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
const obj = (name = 'femur.obj') => new File(['v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nf 1/1 2/1 3/1\n'], name);
/** A GLB with a texture of its own, from its JSON chunk alone. */
const glb = (name: string) => {
  const chunk = JSON.stringify({
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ count: 3 }],
    images: [{ uri: 'x' }],
  });
  const body = new TextEncoder().encode(chunk.padEnd(Math.ceil(chunk.length / 4) * 4, ' '));
  const bytes = new Uint8Array(20 + body.length);
  const view = new DataView(bytes.buffer);
  [0x46546c67, 2, bytes.length, body.length, 0x4e4f534a].forEach((word, i) => view.setUint32(i * 4, word, true));
  bytes.set(body, 20);
  return new File([bytes], name);
};
const fileInput = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
const shown = () => viewer.last as Shown;
const model = () => shown().models[0]!;
const urls = () => [model().url, model().mainTextureUrl, ...model().textures.map((x) => x.url)].join(' ');
const clean = async (count: number) =>
  waitFor(() => expect(screen.getAllByText(t('file.status.clean'))).toHaveLength(count));
const removeButton = (name: string) =>
  screen.getByRole('button', {
    name: (accessible) => accessible.replace(/\s/g, '') === `${t('file.remove')}${name}`.replace(/\s/g, ''),
  });
const toggle = (key: 'show' | 'hide' = 'show') => screen.getByRole('button', { name: t(`form.preview.${key}`) });

/** A form with a model, its main texture and one areas texture, the preview open on that texture. */
async function openPreview() {
  const user = userEvent.setup();
  render(remote(i18n, '/models/new'));
  await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'Femur');
  await user.upload(fileInput(), [obj(), jpg('povrch.jpg'), jpg('oblasti.jpg'), csv('oblasti.csv')]);
  await clean(4);
  await user.click(await screen.findByRole('button', { name: t('form.preview.show') }));
  await screen.findByTestId('viewer');
  await waitFor(() => expect(model().textures).toHaveLength(1));
  const chosen = model().textures[0]!.id;
  act(() => shown().onTextureChange(chosen));
  expect(shown().activeTextureId).toBe(chosen);
  return { user, chosen, before: urls() };
}

/** The findings are listed only when asked (CH-059). */
const openList = async () => {
  const toggle = await screen.findByRole('button', { name: t('check.list') });
  if (toggle.getAttribute('aria-expanded') === 'false') await userEvent.click(toggle);
};

describe('#795 the preview stays', () => {
  it('while another file is uploaded and checked, then takes it', async () => {
    const { user, chosen, before } = await openPreview();
    hold('dalsi.jpg');
    await user.upload(fileInput(), jpg('dalsi.jpg'));
    await waitFor(() => expect(held.get('dalsi.jpg')).toBeTypeOf('function'));
    expect(screen.getByTestId('viewer')).toBeTruthy();
    expect(urls()).toBe(before);
    expect(screen.queryByText(t('form.preview.notYet'))).toBeNull();

    await release('dalsi.jpg');
    await waitFor(() => expect(model().textures).toHaveLength(2));
    expect(urls()).toContain('blob:test/dalsi.jpg');
    expect(shown().activeTextureId).toBe(chosen);
    expect(viewer.built).toBe(1);
  });

  it.each(['MALWARE_DETECTED', 'INVALID_FILE'])('after a file is refused (%s), without it', async (code) => {
    const { user, chosen, before } = await openPreview();
    hold('dalsi.jpg');
    await user.upload(fileInput(), jpg('dalsi.jpg'));
    await release('dalsi.jpg', code);
    expect(urls()).toBe(before);
    expect(shown().activeTextureId).toBe(chosen);
    expect(viewer.built).toBe(1);
  });

  it('with a set the form calls invalid, which keeps its message: areas without their picture, no name', async () => {
    const { user, before } = await openPreview();
    await user.upload(fileInput(), csv('sama.csv'));
    await clean(5);
    await openList();
    expect(screen.getAllByRole('link', { name: t('check.goToFile') }).length).toBeGreaterThan(0);
    await user.clear(screen.getByRole('textbox', { name: t('form.name') }));
    expect(screen.getByTestId('viewer')).toBeTruthy();
    expect(urls()).toBe(before);
    expect(viewer.built).toBe(1);
    // Hidden, it can be opened again: the button does not go away under the keyboard.
    await user.click(toggle('hide'));
    await user.click(toggle());
    await screen.findByTestId('viewer');
  });

  it('a replaced texture stays until the new file is checked, then the new one is shown in its place', async () => {
    const { user, chosen, before } = await openPreview();
    hold('oblasti.jpg');
    await user.upload(fileInput(), jpg('oblasti.jpg'));
    await user.click(await screen.findByRole('button', { name: t('conflict.replace') }));
    await waitFor(() => expect(held.get('oblasti.jpg')).toBeTypeOf('function'));
    expect(urls()).toBe(before);
    expect(shown().activeTextureId).toBe(chosen);

    await release('oblasti.jpg');
    await waitFor(() => expect(urls()).not.toBe(before));
    expect(model().textures.map((x) => x.id)).toEqual([chosen]);
    expect(shown().activeTextureId).toBe(chosen);
    expect(viewer.built).toBe(1);
  });

  it('a GLB with its own texture stays so shown while its replacement is checked', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'Femur');
    await user.upload(fileInput(), glb('femur.glb'));
    await clean(1);
    await user.upload(fileInput(), jpg('nova.jpg'));
    await user.click(await screen.findByRole('button', { name: t('conflict.glb.additional') }));
    await clean(2);
    await user.click(await screen.findByRole('button', { name: t('form.preview.show') }));
    await screen.findByTestId('viewer');
    await waitFor(() => expect(model().textures).toHaveLength(1));
    const before = urls();
    expect(model().mainTextureUrl).toBeFalsy();

    hold('novy.glb');
    await user.upload(fileInput(), glb('novy.glb'));
    await user.click(await screen.findByRole('button', { name: t('conflict.replace') }));
    await waitFor(() => expect(held.get('novy.glb')).toBeTypeOf('function'));
    expect(urls()).toBe(before);
    expect(model().mainTextureUrl).toBeFalsy();
  });

  it('typing in the form does not make the preview read its files again', async () => {
    const { user } = await openPreview();
    const read = vi.spyOn(Blob.prototype, 'slice');
    await user.type(screen.getByRole('textbox', { name: t('form.name') }), ' levý');
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
  });

  it('the chosen main texture stays the main one while its replacement is checked', async () => {
    const { user } = await openPreview();
    await user.click(screen.getByRole('radio', { name: `${t('file.mainChoice')} oblasti.jpg` }));
    await user.click(screen.getByRole('button', { name: t('form.preview.hide') }));
    await user.click(toggle());
    await waitFor(() => expect(model().mainTextureUrl).toContain('blob:test/oblasti.jpg'));
    const before = urls();
    hold('oblasti.jpg');
    await user.upload(fileInput(), jpg('oblasti.jpg'));
    await user.click(await screen.findByRole('button', { name: t('conflict.replace') }));
    await waitFor(() => expect(held.get('oblasti.jpg')).toBeTypeOf('function'));
    expect(urls()).toBe(before);
  });

  it('a replaced model stays until the new one is checked', async () => {
    const { user, before } = await openPreview();
    hold('novy.obj');
    await user.upload(fileInput(), obj('novy.obj'));
    await user.click(await screen.findByRole('button', { name: t('conflict.replace') }));
    await waitFor(() => expect(held.get('novy.obj')).toBeTypeOf('function'));
    expect(urls()).toBe(before);
    await release('novy.obj');
    await waitFor(() => expect(model().url).toContain('blob:test/novy.obj'));
    expect(viewer.built).toBe(1);
  });

  it('a refused new model leaves nothing to show: the focus that was in the preview goes to its heading', async () => {
    const { user } = await openPreview();
    hold('novy.obj');
    await user.upload(fileInput(), obj('novy.obj'));
    await user.click(await screen.findByRole('button', { name: t('conflict.replace') }));
    await waitFor(() => expect(held.get('novy.obj')).toBeTypeOf('function'));
    screen.getByTestId('viewer').focus();
    await release('novy.obj', 'MALWARE_DETECTED');
    expect(screen.queryByTestId('viewer')).toBeNull();
    expect(screen.getByText(t('form.preview.notYet'))).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: t('form.preview.title') }));
  });

  it('a focus outside the preview stays where it is when the preview goes', async () => {
    const { user } = await openPreview();
    hold('novy.obj');
    await user.upload(fileInput(), obj('novy.obj'));
    await user.click(await screen.findByRole('button', { name: t('conflict.replace') }));
    await waitFor(() => expect(held.get('novy.obj')).toBeTypeOf('function'));
    // A button, not a field: React itself puts the focus back into a text field after a commit.
    const other = removeButton('povrch.jpg');
    other.focus();
    expect(document.activeElement).toBe(other);
    await release('novy.obj', 'MALWARE_DETECTED');
    expect(screen.queryByTestId('viewer')).toBeNull();
    expect(document.activeElement).toBe(other);
  });

  it('a removed model leaves the focus where the removal put it', async () => {
    const { user } = await openPreview();
    await user.click(removeButton('femur.obj'));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: t('file.remove') }));
    expect(screen.queryByTestId('viewer')).toBeNull();
    expect(document.activeElement).not.toBe(screen.getByRole('heading', { name: t('form.preview.title') }));
    expect(document.activeElement).not.toBe(document.body);
  });

  it('after the shown texture is removed, the choice says what the model shows', async () => {
    const { user } = await openPreview();
    await user.upload(fileInput(), jpg('dalsi.jpg'));
    await waitFor(() => expect(model().textures).toHaveLength(2));
    await user.click(removeButton('oblasti.jpg'));
    await waitFor(() => expect(model().textures).toHaveLength(1));
    expect(shown().activeTextureId).toBeNull();
    expect(shown().textures.map((x) => x.id)).toContain(shown().activeTextureId);
  });
});

describe('#795 the files the preview shows', () => {
  const entry = (key: string, status: FileEntry['status'], extra: Partial<FileEntry> = {}) =>
    ({ key, status, uploadId: status === 'clean' ? `u-${key}` : undefined, ...extra }) as FileEntry;
  const keys = (entries: readonly FileEntry[]) => entries.map((e) => e.key);

  it('are the checked ones; one on its way again keeps the checked one, one refused does not', () => {
    const before = [entry('a', 'clean'), entry('b', 'clean'), entry('c', 'clean'), entry('d', 'clean')];
    const after = [
      entry('a', 'uploading'),
      entry('b', 'interrupted'),
      entry('c', 'rejected'),
      entry('d', 'blocked'),
      entry('new', 'checking'),
    ];
    expect(previewFiles(after, before)).toEqual([before[0], before[1]]);
    expect(keys(previewFiles([entry('e', 'invalid'), entry('f', 'clean')], before))).toEqual(['f']);
  });

  it('shows a held model in the mode it was shown in, whatever the coming one was answered', () => {
    const shown = { check: { type: 'obj', errors: [], warnings: [] } } as Partial<FileEntry>;
    const picture = { check: { type: 'png', errors: [], warnings: [] } } as Partial<FileEntry>;
    const before = [entry('o', 'clean', shown), entry('p', 'clean', picture)];
    const coming = entry('g', 'uploading', {
      check: { type: 'glb', errors: [], warnings: [] },
      standsFor: ['u-o'],
    });
    expect(previewOf([coming, before[1]!], before, 'undecided', null, 'additional')).toMatchObject({
      mode: 'undecided',
      mainKey: 'p',
    });
  });

  it('keeps the replaced one through a second replacement, and the answers that went with it', () => {
    const picture = { check: { type: 'png', errors: [], warnings: [] } } as Partial<FileEntry>;
    const model = { check: { type: 'glb', errors: [], warnings: [] } } as Partial<FileEntry>;
    const before = [entry('g', 'clean', model), entry('a', 'clean', picture)];
    const second = entry('g3', 'uploading', { ...model, standsFor: ['u-g'] });
    const after = [second, before[1]!];
    // The GLB kept its own texture: no main one among the pictures while the new model is on its way.
    expect(previewOf(after, before, 'additional', 'a', 'undecided')).toEqual({
      entries: before,
      mode: 'additional',
      mainKey: null,
    });
    const done = entry('g3', 'clean', model);
    expect(previewOf([done, before[1]!], before, 'additional', 'a', 'undecided')).toMatchObject({
      mode: 'undecided',
      mainKey: 'a',
    });
    const third = entry('a3', 'clean', { tookPlaceOf: ['a2', 'a'] });
    expect(textureViewId([third], 'u-a3')).toBe('a');
    expect(textureViewId([entry('b', 'clean')], 'u-b')).toBe('b');
  });
});

describe('#805 what "Odebrat" restores after a save that stays in the form', () => {
  it.each([
    ['without a main texture', 'OTHER_TEXTURE', 'additional'],
    ['with one', 'MAIN_TEXTURE', 'undecided'],
  ] as const)('is the mode of the model the save stored, %s, not of an older one', (_name, role, mode) => {
    const file = (name: string) => new File([], name);
    const entry = (key: string, extra: Partial<FileEntry> = {}) =>
      ({ key, file: file(key), status: 'clean', uploadId: `u-${key}`, ...extra }) as FileEntry;
    const older = entry('a', { stored: { role: 'MODEL' }, restoreMode: 'replace' });
    const sent = [entry('b', { replaced: older, standsFor: ['u-a'] }), entry('p')];
    // Added while that one was being saved.
    const coming = entry('c', { replaced: older, standsFor: ['u-b', 'u-a'] });
    const after = afterSave([coming, sent[1]!], sent, {
      uploadId: 'u-b',
      fileSenseType: 'MODEL',
      relatedFiles: [{ uploadId: 'u-p', fileSenseType: role, relatedFiles: [] }],
    });
    expect(after[0]!.replaced).toMatchObject({ key: 'b', restoreMode: mode });
  });
});

describe('#805 the preview after a save that stays in the form', () => {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
    });
  /** The create succeeds, publishing is refused: the form stays. */
  const api = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'https://app');
    if (init?.method === 'POST' && pathname === '/api/models')
      return json(
        { id: 'p', kind: 'model-processing', state: 'succeeded', created: 'x', resource: { type: 'model', id: 'm1' } },
        202,
      );
    if (pathname === '/api/models/m1') return json({ id: 'm1', name: 'Femur', state: 'draft', version: 1 });
    return json({ type: 'x', title: 'x', status: 422, code: 'VALIDATION_FAILED' }, 422);
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['as it was added', false],
    ['replaced', true],
  ])('keeps the chosen texture, %s', async (_name, replaced) => {
    const { user, chosen } = await openPreview();
    if (replaced) {
      await user.upload(fileInput(), jpg('oblasti.jpg'));
      await user.click(await screen.findByRole('button', { name: t('conflict.replace') }));
      await clean(4);
      await waitFor(() => expect(urls()).toContain('blob:test/oblasti.jpg'));
    }
    expect(shown().activeTextureId).toBe(chosen);
    const before = urls();
    vi.stubGlobal('fetch', api);
    await user.click(screen.getByRole('button', { name: t('form.publish') }));
    // MOD-052: no origin said for this new model, so publishing asks first.
    await user.click(await screen.findByRole('button', { name: t('form.warningsDialog.publish') }));
    await screen.findByText(t('form.publishFailed.title'));
    await screen.findByTestId('viewer');
    expect(shown().activeTextureId).toBe(chosen);
    expect(model().textures.map((x) => x.id)).toEqual([chosen]);
    expect(urls()).toBe(before);
    expect(viewer.built).toBe(1);
  });
});
