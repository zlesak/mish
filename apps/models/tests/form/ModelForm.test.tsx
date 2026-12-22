// @vitest-environment jsdom
// The upload form as the teacher uses it (DEVCR-M2-7 MAJOR 3/4): the real form, @mish/auth with a fake Keycloak and
// the real generated client over a fake API (fetch). Only the upload transport is replaced: uploadFile (XHR) answers
// with a file-check operation and its stream ends clean at once.
import { act, cleanup, configure, getConfig, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { focusManager, onlineManager } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGetModelQueryKey, getGetModelQueryOptions } from '@mish/api-client/models';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { handleAreaColorRequest, type AreaColorRequest } from '../../src/form/areaColors.core';
import { loadI18n, remote, shellQueryClient } from '../render';

vi.mock('@mish/api-client', async (original) => {
  const actual = await original<typeof import('@mish/api-client')>();
  let n = 0;
  return {
    ...actual,
    uploadFile: vi.fn(async () => ({ id: `chk${++n}`, kind: 'file-check', state: 'running', created: 'x' })),
    followOperation: vi.fn(async (id: string) => ({
      reason: 'finished',
      operation: { id, kind: 'file-check', state: 'succeeded', created: 'x', result: { uploadId: `u-${id}` } },
    })),
  };
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  });
const model = {
  id: 'm9',
  name: 'Koule',
  state: 'draft',
  processingState: 'ready',
  ownerId: 'alice-sub',
  version: 1,
  model: { id: 'f1', name: 'koule.obj', senseType: 'MODEL', relatedFiles: [] },
};
let publishAnswers: Response[] = [];
/** What the server holds now: a test changes it as another user would; a save with an older version meets the 409. */
let server: typeof model & { studentDescription?: string } = model;
const api = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  if (method === 'POST' && url.pathname === '/api/models')
    return json(
      { id: 'proc', kind: 'model-processing', state: 'succeeded', created: 'x', resource: { type: 'model', id: 'm9' } },
      202,
    );
  if (method === 'GET' && url.pathname === '/api/models/m9') return json(server);
  if (method === 'PUT' && url.pathname === '/api/models/m9') {
    const { version, ...body } = JSON.parse(String(init?.body)) as { version: number; name: string };
    if (version !== server.version) return json({ type: 'x', title: 'x', status: 409, code: 'VERSION_CONFLICT' }, 409);
    server = { ...server, name: body.name, version: version + 1 };
    return json({ id: 'proc', kind: 'model-processing', state: 'succeeded', created: 'x' }, 202);
  }
  if (method === 'POST' && url.pathname === '/api/models/m9/publish')
    return publishAnswers.shift() ?? json({ ...model, state: 'published' });
  return json({ type: 'x', title: 'x', status: 404, code: 'NOT_FOUND' }, 404);
});
const calls = (method: string, path: string) =>
  api.mock.calls.filter(
    ([u, init]) => (init?.method ?? 'GET') === method && new URL(String(u), 'https://app').pathname === path,
  ).length;

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', api);
});
beforeEach(() => {
  api.mockClear();
  publishAnswers = [];
  server = model;
});
afterEach(() => cleanup());

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`models:${key}`, values);
const objWithUv = () => new File(['v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nf 1/1 2/1 3/1\n'], 'koule.obj');
const objWithoutUv = () => new File(['v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'], 'koule.obj');

async function fillForm(file: File) {
  const user = userEvent.setup();
  render(remote(i18n, '/models/new'));
  await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'Koule');
  await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, file);
  await screen.findByText(t('file.status.clean'));
  return user;
}

// The first render and the first open dialogs (React Aria, jsdom) are cold code: hundreds of ms on a fast machine,
// seconds on a 2-core CI runner. Done once here (own hook timeout 60 s), so the first test's timeout measures the page.
beforeAll(async () => {
  // Waits here may take seconds on a cold CI runner; the warm-up asserts nothing about speed.
  const previous = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: 30_000 });
  try {
    await Promise.all([import('@mish/ui/dialog'), import('../../src/form/ModelForm')]);
    const user = await fillForm(objWithoutUv());
    await user.click(screen.getByRole('button', { name: t('form.publish') }));
    await screen.findByRole('alertdialog', { name: t('form.warningsDialog.title') });
    cleanup();
    api.mockClear();
  } finally {
    configure({ asyncUtilTimeout: previous });
  }
}, 60_000);

describe('publishing with warnings (#46): "Publikovat model s upozorněními?"', () => {
  it('asks first; Zpět k úpravám saves nothing; Uložit jako koncept creates without publishing', async () => {
    const user = await fillForm(objWithoutUv());
    await user.click(screen.getByRole('button', { name: t('form.publish') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('form.warningsDialog.title') });
    expect(dialog.textContent).toContain(t('check.OBJ_WITHOUT_TEXTURE_COORDS', { file: 'koule.obj' }));
    await user.click(screen.getByRole('button', { name: t('form.warningsDialog.back') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(calls('POST', '/api/models')).toBe(0);

    await user.click(screen.getByRole('button', { name: t('form.publish') }));
    await screen.findByRole('alertdialog', { name: t('form.warningsDialog.title') });
    const inDialog = screen.getAllByRole('button', { name: t('form.saveDraft') }).at(-1)!;
    await user.click(inDialog);
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9'));
    expect(calls('POST', '/api/models')).toBe(1);
    expect(calls('POST', '/api/models/m9/publish')).toBe(0);
  });

  it('Přesto publikovat creates and publishes', async () => {
    const user = await fillForm(objWithoutUv());
    await user.click(screen.getByRole('button', { name: t('form.publish') }));
    await user.click(await screen.findByRole('button', { name: t('form.warningsDialog.publish') }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9'));
    expect(calls('POST', '/api/models/m9/publish')).toBe(1);
  });
});

/** PNG signature + IHDR with width × height (enough for the type and size checks of the form). */
function png(name: string, width = 64, height = 64): File {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return new File([bytes], name);
}

/**
 * A worker stand-in that runs the real request handler (CSV parse + @mish/model-files checkAreaColors); only the
 * browser's image decoder is replaced by a mask painted all green.
 */
class GreenMaskWorker {
  static requests: AreaColorRequest[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  postMessage(request: AreaColorRequest) {
    GreenMaskWorker.requests.push(request);
    const decode = async () => {
      const data = new Uint8ClampedArray(64 * 64 * 4);
      for (let p = 0; p < data.length; p += 4) data.set([0, 255, 0, 255], p);
      return { width: 64, height: 64, data };
    };
    void handleAreaColorRequest(request, { decode }).then((data) => this.onmessage?.({ data } as MessageEvent));
  }
  terminate() {}
}

describe('the colour check of areas (#43): warnings in Kontrola and before publishing', () => {
  beforeEach(() => {
    GreenMaskWorker.requests = [];
    vi.stubGlobal('Worker', GreenMaskWorker);
    vi.stubGlobal('OffscreenCanvas', class {});
  });
  afterEach(() => {
    vi.stubGlobal('Worker', undefined);
    vi.stubGlobal('OffscreenCanvas', undefined);
  });

  it('a CSV colour the texture does not have is a warning; publishing asks about it, saving does not block', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'Femur');
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, [
      objWithUv(),
      png('femur.png'),
      png('parts1.png'),
      new File(['#00ff00;Tělo\n#ff0000;Hlavice\n'], 'parts1.csv'),
    ]);
    const text = t('check.AREA_COLOR_MISSING', {
      file: 'parts1.csv',
      color: '#ff0000',
      name: 'Hlavice',
      texture: 'parts1',
    });
    expect(await screen.findByText(text)).toBeTruthy();
    expect(GreenMaskWorker.requests).toHaveLength(1);
    expect(GreenMaskWorker.requests[0]).toMatchObject({ width: 64, height: 64 });
    await waitFor(() => expect(screen.getAllByText(t('file.status.clean'))).toHaveLength(4));

    await user.click(screen.getByRole('button', { name: t('form.publish') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('form.warningsDialog.title') });
    expect(dialog.textContent).toContain(text);
    await user.click(screen.getByRole('button', { name: t('form.warningsDialog.publish') }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9'));
  });
});

describe('a failed publish after a successful create (MAJOR 4)', () => {
  it('moves to the edit page of the created draft with a precise message; Publikovat there only publishes', async () => {
    publishAnswers = [json({ type: 'x', title: 'x', status: 503, code: 'SERVICE_UNAVAILABLE' }, 503)];
    const user = await fillForm(objWithUv());
    await user.click(screen.getByRole('button', { name: t('form.publish') }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9/edit'));
    expect(await screen.findByText(t('form.publishFailed.title'))).toBeTruthy();
    expect(calls('POST', '/api/models')).toBe(1);

    await user.click(screen.getByRole('button', { name: t('form.publish') }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9'));
    expect(calls('POST', '/api/models/m9/publish')).toBe(2);
    expect(calls('POST', '/api/models')).toBe(1);
    expect(calls('PUT', '/api/models/m9')).toBe(0);
  });
});

describe('"Odejít ze stránky?" (board MStavy2)', () => {
  it('a link out of a form with changes asks; Zůstat stays, Odejít leaves', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'Rozepsaný');
    await user.click(screen.getByRole('link', { name: 'Informace' }));
    await screen.findByRole('alertdialog', { name: t('form.leave.title') });
    await user.click(screen.getByRole('button', { name: t('form.leave.stay') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByTestId('where').textContent).toBe('/models/new');
    expect(screen.getByRole('textbox', { name: t('form.name') })).toHaveProperty('value', 'Rozepsaný');

    await user.click(screen.getByRole('link', { name: 'Informace' }));
    await user.click(await screen.findByRole('button', { name: t('form.leave.leave') }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/info'));
  });

  it('an untouched form lets the link go without asking', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.click(screen.getByRole('link', { name: 'Informace' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('the edited model is read once (#523)', () => {
  const nameField = () => screen.findByRole<HTMLInputElement>('textbox', { name: t('form.name') });
  const putVersions = () =>
    api.mock.calls
      .filter(([, init]) => init?.method === 'PUT')
      .map(([, init]) => (JSON.parse(String(init?.body)) as { version: number }).version);
  beforeEach(() => window.history.replaceState(null, '', '/models/m9/edit'));
  afterEach(() => {
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
    window.history.replaceState(null, '', '/');
  });

  it('focus, reconnect or another read of the model keeps unsaved work; saving shows the 409 dialog, which loads the current version', async () => {
    const user = userEvent.setup();
    const queryClient = shellQueryClient();
    render(remote(i18n, '/models/m9/edit', queryClient));
    const field = await nameField();
    await user.clear(field);
    await user.type(field, 'Moje koule');
    await user.type(screen.getByRole('textbox', { name: t('form.description') }), 'Můj popis');
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, png('moje.png'));
    await screen.findByText(t('file.status.clean'));

    server = { ...model, name: 'Koule od Dany', version: 2 };
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(await nameField()).toHaveProperty('value', 'Moje koule');
    // Another component reads the same model (the detail's query): its answer does not reach the form either.
    await act(() => queryClient.fetchQuery(getGetModelQueryOptions('m9')));
    expect(await nameField()).toHaveProperty('value', 'Moje koule');
    expect(screen.getByRole('textbox', { name: t('form.description') })).toHaveProperty('value', 'Můj popis');
    expect(document.body.textContent).toContain('moje.png');

    // Without the new file: its impact preview is not under test here.
    await user.click(screen.getByRole('button', { name: /moje\.png/ }));
    await user.click(screen.getByRole('button', { name: t('form.save') }));
    await screen.findByRole('alertdialog', { name: t('conflict.title') });
    expect(putVersions()).toEqual([1]);
    await user.click(screen.getByRole('button', { name: t('conflict.reload') }));
    await waitFor(async () => expect(await nameField()).toHaveProperty('value', 'Koule od Dany'));

    await user.type(await nameField(), ' a moje');
    await user.click(screen.getByRole('button', { name: t('form.save') }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9'));
    expect(putVersions()).toEqual([1, 2]);
  });

  it('opening the form reads the model again, whatever the detail or an earlier edit left in the cache', async () => {
    const user = userEvent.setup();
    const queryClient = shellQueryClient();
    // The detail page the teacher came from has the model cached; someone saved a newer version since.
    queryClient.setQueryData(getGetModelQueryKey('m9'), model);
    server = { ...model, name: 'Koule 2', version: 2 };
    render(remote(i18n, '/models/m9/edit', queryClient));
    // The first form shown is the current one: an old one would take the first keystrokes and then be replaced.
    expect(await nameField()).toHaveProperty('value', 'Koule 2');

    // The form's own save makes version 3, and the next form starts from it.
    await user.type(await nameField(), '!');
    await user.click(screen.getByRole('button', { name: t('form.save') }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9'));
    cleanup();
    render(remote(i18n, '/models/m9/edit', queryClient));
    expect(await nameField()).toHaveProperty('value', 'Koule 2!');
    await user.type(await nameField(), '!');
    await user.click(screen.getByRole('button', { name: t('form.save') }));
    await waitFor(() => expect(putVersions()).toEqual([2, 3]));
  });
});
