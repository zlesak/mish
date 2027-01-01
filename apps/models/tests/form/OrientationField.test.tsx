// @vitest-environment jsdom
// PV-14 (#296, MOD-034, R94): the optional anatomical orientation of a model in the real form over a fake API (fetch),
// and its way to the viewer's view cube (the form preview and the model detail). The viewer is a stand-in that keeps
// the props it was given; the cube itself (Latin names from an orientation) is tested in @mish/3d-viewer.
import { cleanup, configure, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';
import { chooseAxis } from '../../src/form/OrientationField';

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

vi.mock('@mish/api-client', async (original) => {
  const actual = await original<typeof import('@mish/api-client')>();
  let n = 0;
  return {
    ...actual,
    // A new file (DEVCR-PV-14 MINOR-2, create): its file-check ends clean at once.
    uploadFile: vi.fn(async () => ({ id: `chk${++n}`, kind: 'file-check', state: 'running', created: 'x' })),
    followOperation: vi.fn(async (id: string) => ({
      reason: 'finished',
      operation: id.startsWith('chk')
        ? { id, kind: 'file-check', state: 'succeeded', created: 'x', result: { uploadId: `u-${id}` } }
        : { id, kind: 'model-processing', state: 'succeeded', created: 'x', resource: { type: 'model', id } },
    })),
  };
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  });
const base = {
  name: 'Lebka',
  state: 'draft',
  processingState: 'ready',
  ownerId: 'alice-sub',
  creatorId: 'alice-sub',
  version: 2,
  model: {
    id: 's-obj',
    name: 'lebka.obj',
    senseType: 'MODEL',
    size: 4096,
    relatedFiles: [{ id: 's-main', name: 'Povrch', senseType: 'MAIN_TEXTURE', size: 2048, relatedFiles: [] }],
  },
  mainTexture: { id: 's-main', name: 'Povrch', textureFileId: 's-main' },
  otherTextures: [],
};
/** m1 has no orientation; m2 faces +Z with +Y up (the glTF convention). */
const stored: Record<string, unknown> = {
  m1: { ...base, id: 'm1', orientation: null },
  m2: { ...base, id: 'm2', orientation: { front: '+z', up: '+y' } },
};
const bodies: { method: string; path: string; body: unknown }[] = [];
const api = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  bodies.push({ method, path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : null });
  const id = url.pathname.split('/')[3] ?? '';
  if (method === 'GET' && url.pathname === `/api/models/${id}` && stored[id]) return json(stored[id]);
  if (method === 'POST' && url.pathname === '/api/models')
    return json(
      { id: 'proc', kind: 'model-processing', state: 'succeeded', created: 'x', resource: { id: 'm1' } },
      202,
    );
  if (method === 'PUT' && stored[id])
    return json({ id: 'proc', kind: 'model-processing', state: 'succeeded', created: 'x', resource: { id } }, 202);
  return json({ type: 'x', title: 'x', status: 404, code: 'NOT_FOUND' }, 404);
});
const sent = (path: string, method = 'PUT') =>
  bodies.filter((b) => b.method === method && b.path === path).map((b) => b.body);

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', api);
  const previous = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: 30_000 });
  try {
    await Promise.all([
      import('../../src/form/ModelForm'),
      import('../../src/form/FormPreview'),
      import('../../src/detail/Scene'),
    ]);
  } finally {
    configure({ asyncUtilTimeout: previous });
  }
}, 60_000);
beforeEach(() => {
  api.mockClear();
  bodies.length = 0;
  viewer.last = null;
});
afterEach(() => cleanup());

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`models:${key}`, values);
const front = () => screen.getByRole('combobox', { name: t('form.orientation.front') }) as HTMLSelectElement;
const up = () => screen.getByRole('combobox', { name: t('form.orientation.up') }) as HTMLSelectElement;

async function openEdit(id: string) {
  const user = userEvent.setup();
  render(remote(i18n, `/models/${id}/edit`));
  await screen.findByRole('textbox', { name: t('form.name') });
  return user;
}

describe('chooseAxis: the two axes stay perpendicular (MOD-034)', () => {
  it('a choice on another axis only changes its own direction', () => {
    expect(chooseAxis({ front: '+z', up: '+y' }, 'front', '-x')).toEqual({ front: '-x', up: '+y' });
    expect(chooseAxis({ front: '+z', up: '+y' }, 'up', '-x')).toEqual({ front: '+z', up: '-x' });
    expect(chooseAxis({ front: '+z', up: '+y' }, 'front', '-z')).toEqual({ front: '-z', up: '+y' });
  });

  it('a choice on the axis of the other direction moves the other one to the old value (never +z and -z)', () => {
    expect(chooseAxis({ front: '+z', up: '+y' }, 'front', '+y')).toEqual({ front: '+y', up: '+z' });
    expect(chooseAxis({ front: '+z', up: '+y' }, 'front', '-y')).toEqual({ front: '-y', up: '+z' });
    expect(chooseAxis({ front: '+z', up: '+y' }, 'up', '-z')).toEqual({ front: '+y', up: '-z' });
    const axes = ['+x', '-x', '+y', '-y', '+z', '-z'] as const;
    for (const f of axes)
      for (const u of axes) {
        if (f[1] === u[1]) continue;
        for (const which of ['front', 'up'] as const)
          for (const axis of axes) {
            const next = chooseAxis({ front: f, up: u }, which, axis);
            expect(next[which]).toBe(axis);
            expect(next.front[1]).not.toBe(next.up[1]);
          }
      }
  });
});

describe('PV-14 the orientation in the model form (#296)', () => {
  it('a model without one says so; "Nastavit orientaci" sets front +Z, up +Y and the save sends it', async () => {
    const user = await openEdit('m1');
    expect(screen.getByText(t('form.orientation.none'))).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: t('form.orientation.front') })).toBeNull();
    await user.click(screen.getByRole('button', { name: t('form.orientation.set') }));
    expect([front().value, up().value]).toEqual(['+z', '+y']);
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('/api/models/m1')).toHaveLength(1));
    expect(sent('/api/models/m1')[0]).toMatchObject({ orientation: { front: '+z', up: '+y' } });
    expect(sent('/api/models/m1')[0]).not.toHaveProperty('files');
  });

  it('the stored orientation is shown; choosing the up axis as the front swaps them, and the save sends both', async () => {
    const user = await openEdit('m2');
    expect([front().value, up().value]).toEqual(['+z', '+y']);
    await user.selectOptions(front(), '+y');
    expect([front().value, up().value]).toEqual(['+y', '+z']);
    await user.selectOptions(up(), '-x');
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('/api/models/m2')).toHaveLength(1));
    expect(sent('/api/models/m2')[0]).toMatchObject({ orientation: { front: '+y', up: '-x' } });
  });

  it('"Smazat orientaci" removes it and the save sends null (MOD-034)', async () => {
    const user = await openEdit('m2');
    await user.click(screen.getByRole('button', { name: t('form.orientation.clear') }));
    expect(screen.getByText(t('form.orientation.none'))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(sent('/api/models/m2')).toHaveLength(1));
    expect(sent('/api/models/m2')[0]).toHaveProperty('orientation', null);
  });

  it('a changed orientation is a change of the form (the leave guard asks); an untouched one is not', async () => {
    const untouched = await openEdit('m2');
    await untouched.click(screen.getByRole('link', { name: 'Informace' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    cleanup();
    const user = await openEdit('m2');
    await user.selectOptions(up(), '-y');
    await user.click(screen.getByRole('link', { name: 'Informace' }));
    expect(await screen.findByRole('alertdialog', { name: t('form.leave.title') })).toBeTruthy();
    expect(screen.getByTestId('where').textContent).toBe('/models/m2/edit');
  });

  it('the form preview hands the chosen orientation to the viewer (its view cube names the views)', async () => {
    const user = await openEdit('m2');
    await user.selectOptions(front(), '-x');
    await user.click(await screen.findByRole('button', { name: t('form.preview.show') }));
    await waitFor(() => expect(viewer.last).not.toBeNull());
    expect(viewer.last?.['orientation']).toEqual({ front: '-x', up: '+y' });
    await user.click(screen.getByRole('button', { name: t('form.orientation.clear') }));
    await waitFor(() => expect(viewer.last).not.toHaveProperty('orientation'));
  });
});

describe('the orientation sits by the 3D preview (#994)', () => {
  it('is a group of the section of the looks, not of the basic data, and keeps its explanation', async () => {
    const user = await openEdit('m1');
    const looks = screen.getByRole('region', { name: t('form.look.title') });
    const group = within(looks).getByRole('group', { name: t('form.orientation.title') });
    const basics = screen.getByRole('region', { name: t('form.basics') });
    expect(within(basics).queryByRole('group', { name: t('form.orientation.title') })).toBeNull();
    await user.click(within(group).getByRole('button', { name: t('form.orientation.help') }));
    await waitFor(() => expect(screen.getAllByText(t('form.orientation.hint'))).toHaveLength(2));
  });
});

describe('PV-14 the model detail hands the stored orientation to the viewer', () => {
  it('with an orientation the viewer gets it; without one it gets none', async () => {
    render(remote(i18n, '/models/m2'));
    await waitFor(() => expect(viewer.last).not.toBeNull());
    expect(viewer.last?.['orientation']).toEqual({ front: '+z', up: '+y' });
    cleanup();
    viewer.last = null;
    render(remote(i18n, '/models/m1'));
    await waitFor(() => expect(viewer.last).not.toBeNull());
    expect(viewer.last).not.toHaveProperty('orientation');
  });
});

describe('DEVCR-PV-14 MINOR-2 (d5): a new model sends its orientation', () => {
  it('"Nastavit orientaci" in the create form: createModel sends it with the files', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'Koule');
    await user.upload(
      document.querySelector<HTMLInputElement>('input[type="file"]')!,
      new File(['v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nf 1/1 2/1 3/1\n'], 'koule.obj'),
    );
    await screen.findByText(t('file.status.clean'));
    await user.click(screen.getByRole('button', { name: t('form.orientation.set') }));
    await user.selectOptions(front(), '+x');
    await user.click(screen.getAllByRole('button', { name: t('form.saveDraft') })[0]!);
    await waitFor(() => expect(sent('/api/models', 'POST')).toHaveLength(1));
    expect(sent('/api/models', 'POST')[0]).toMatchObject({
      name: 'Koule',
      orientation: { front: '+x', up: '+y' },
      files: { fileSenseType: 'MODEL' },
    });
  });
});

describe('DEVCR-PV-14 MINOR-1: keyboard focus stays in the field (WCAG 2.4.3)', () => {
  it('Enter on "Nastavit orientaci" focuses the front select; Enter on "Smazat orientaci" focuses the set button', async () => {
    const user = await openEdit('m1');
    screen.getByRole('button', { name: t('form.orientation.set') }).focus();
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(front());
    screen.getByRole('button', { name: t('form.orientation.clear') }).focus();
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t('form.orientation.set') }));
  });
});
