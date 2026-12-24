// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileEntry } from '../../src/form/files';
import FormPreview from '../../src/form/FormPreview';

// The viewer's part as a stand-in: what the preview hands it, and the URL it would download each file from.
const scene = vi.hoisted(() => ({ urls: {} as Record<string, string> }));
vi.mock('../../src/detail/Scene', () => ({
  default: ({ model, fileUrl }: { model: SceneModel; fileUrl: (modelId: string, fileId: string) => string }) => {
    const ids = [model.model.id, model.mainTexture?.textureFileId, ...model.otherTextures.map((t) => t.textureFileId)];
    scene.urls = Object.fromEntries(ids.flatMap((id) => (id ? [[id, fileUrl(model.id, id)]] : [])));
    return null;
  },
}));
interface SceneModel {
  id: string;
  model: { id: string };
  mainTexture: { textureFileId: string } | null;
  otherTextures: { textureFileId: string }[];
}

const create = vi.fn<(file: Blob) => string>();
const revoke = vi.fn<(url: string) => void>();
let made = 0;
beforeEach(() => {
  made = 0;
  create.mockReset().mockImplementation((file) => `blob:test/${(file as File).name}/${++made}`);
  revoke.mockReset();
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function entry(name: string, type: 'obj' | 'png', extra: Partial<FileEntry> = {}): FileEntry {
  return {
    key: name,
    file: new File(['x'], name),
    check: { type },
    status: 'clean',
    progress: 100,
    uploadId: `up-${name}`,
    idempotencyKey: name,
    label: name,
    ...extra,
  } as FileEntry;
}

/** The preview as the form draws it, in React's strict mode (effects run, are cleaned up and run again). */
function preview(entries: readonly FileEntry[]) {
  const element = (list: readonly FileEntry[]) => (
    <StrictMode>
      <FormPreview entries={list} mode="additional" mainKey="main.png" name="Kost" />
    </StrictMode>
  );
  const view = render(element(entries));
  return {
    update: async (list: readonly FileEntry[]) => {
      view.rerender(element(list));
      await Promise.resolve();
    },
    unmount: async () => {
      view.unmount();
      await Promise.resolve();
    },
  };
}

const revoked = () => revoke.mock.calls.map(([url]) => url);

describe('#787 the object URLs of the form’s preview', () => {
  const files = () => [entry('kost.obj', 'obj'), entry('main.png', 'png'), entry('a.png', 'png')];

  it('one URL per file, kept while the file stays: another added, removed, checked again or renamed', async () => {
    const [obj, main, a] = files();
    const view = preview([obj!, main!, a!]);
    await Promise.resolve();
    const first = { ...scene.urls };
    expect(Object.values(first)).toHaveLength(3);
    expect(create).toHaveBeenCalledTimes(3);
    expect(revoked()).toEqual([]);

    const b = entry('b.png', 'png');
    await view.update([obj!, main!, a!, b]);
    expect(scene.urls).toMatchObject(first);
    expect(create).toHaveBeenCalledTimes(4);

    await view.update([obj!, main!, { ...a!, label: 'Jiný název' }, { ...b, progress: 40, status: 'uploading' }]);
    expect(scene.urls).toEqual(first);
    // Checked again: not handed out meanwhile, the same one afterwards.
    await view.update([obj!, main!, { ...a!, status: 'checking' }, b]);
    await view.update([obj!, main!, a!, b]);
    expect(scene.urls).toMatchObject(first);
    expect(create).toHaveBeenCalledTimes(4);
    expect(revoked()).toEqual([]);
  });

  it('a file that leaves has its URL revoked, once; the rest when the preview closes', async () => {
    const [obj, main, a] = files();
    const b = entry('b.png', 'png');
    const view = preview([obj!, main!, a!, b]);
    await Promise.resolve();
    const first = { ...scene.urls };

    await view.update([obj!, main!, a!]);
    expect(revoked()).toEqual([first['up-b.png']]);
    await view.update([obj!, main!, { ...a!, label: 'Jiný název' }]);
    expect(revoked()).toEqual([first['up-b.png']]);

    await view.unmount();
    expect(revoked().sort()).toEqual(Object.values(first).sort());
  });

  it('a new file in the place of an old one gets its own URL', async () => {
    const [obj, main, a] = files();
    const view = preview([obj!, main!, a!]);
    await Promise.resolve();
    const first = { ...scene.urls };
    await view.update([obj!, main!, entry('a.png', 'png', { uploadId: 'up-a2' })]);
    expect(scene.urls['up-a2']).not.toBe(first['up-a.png']);
    expect(scene.urls['up-main.png']).toBe(first['up-main.png']);
    expect(revoked()).toEqual([first['up-a.png']]);
  });
});
