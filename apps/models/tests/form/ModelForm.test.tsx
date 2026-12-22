// @vitest-environment jsdom
// The upload form as the teacher uses it (DEVCR-M2-7 MAJOR 3/4): the real form, @mish/auth with a fake Keycloak and
// the real generated client over a fake API (fetch). Only the upload transport is replaced: uploadFile (XHR) answers
// with a file-check operation and its stream ends clean at once.
import { act, cleanup, configure, getConfig, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { focusManager, onlineManager } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGetModelQueryKey, getGetModelQueryOptions } from '@mish/api-client/models';
import { followOperation } from '@mish/api-client';
import { problemMessage, type I18n } from '@mish/i18n';
import { LEAVE_GUARD_CHECK_EVENT } from '@mish/ui/leave-guard';
import { fakeAuth, tokensFor } from '../auth';
import { handleAreaColorRequest, type AreaColorRequest } from '../../src/form/areaColors.core';
import { events, loadI18n, remote, shellQueryClient } from '../render';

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
/** Answers of the publish that are not the server's: a refusal, or (a function) a lost or slow request. */
let publishAnswers: (Response | (() => Promise<Response>))[] = [];
/** What the server holds now: a test changes it as another user would; a save with an older version meets the 409. */
let server: typeof model & { studentDescription?: string | null } = model;
type SentFile = { uploadId: string; name?: string; fileSenseType: string; relatedFiles?: SentFile[] };
const storedFile = (f: SentFile): object => ({
  id: f.uploadId,
  name: f.name,
  senseType: f.fileSenseType,
  relatedFiles: (f.relatedFiles ?? []).map(storedFile),
});
/** #524: this many creates are committed but their answers are lost; the state the accepted operation reports. */
let lostCreates = 0;
let processingState = 'succeeded';
const api = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  if (method === 'POST' && url.pathname === '/api/models' && lostCreates > 0) {
    lostCreates--;
    throw new TypeError('Failed to fetch');
  }
  if (method === 'POST' && url.pathname === '/api/models')
    return json(
      {
        id: 'proc',
        kind: 'model-processing',
        state: processingState,
        created: 'x',
        resource: { type: 'model', id: 'm9' },
      },
      202,
    );
  if (method === 'GET' && url.pathname === '/api/models/m9') return json(server);
  if (method === 'PUT' && url.pathname === '/api/models/m9') {
    const { version, files, ...body } = JSON.parse(String(init?.body)) as {
      version: number;
      name: string;
      files?: SentFile;
    };
    if (version !== server.version) return versionConflict();
    server = { ...server, name: body.name, version: version + 1 };
    if (files) server = { ...server, model: storedFile(files) as typeof model.model };
    return json({ id: 'proc', kind: 'model-processing', state: 'succeeded', created: 'x' }, 202);
  }
  if (method === 'POST' && url.pathname === '/api/models/m9/publish') {
    const answer = publishAnswers.shift();
    if (answer) return typeof answer === 'function' ? answer() : answer;
    const { version } = JSON.parse(String(init?.body)) as { version: number };
    if (version !== server.version) return versionConflict();
    if (server.state !== 'published') server = { ...server, state: 'published', version: version + 1 };
    return json(server);
  }
  if (method === 'POST' && url.pathname === '/api/models/m9/impact')
    return json({ quizzes: [], chapters: [], relinked: [], removed: [], added: [] });
  return json({ type: 'x', title: 'x', status: 404, code: 'NOT_FOUND' }, 404);
});
const versionConflict = () => json({ type: 'x', title: 'x', status: 409, code: 'VERSION_CONFLICT' }, 409);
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
  lostCreates = 0;
  processingState = 'succeeded';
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

describe('the Idempotency-Key of createModel (#524)', () => {
  const keys = () =>
    api.mock.calls
      .filter(([u, i]) => i?.method === 'POST' && new URL(String(u), 'https://app').pathname === '/api/models')
      .map(([, i]) => new Headers(i?.headers).get('Idempotency-Key'));
  const save = async (user: ReturnType<typeof userEvent.setup>, count: number) => {
    await waitFor(() =>
      expect(screen.getByRole('button', { name: t('form.saveDraft') })).toHaveProperty('disabled', false),
    );
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(keys()).toHaveLength(count));
  };
  const name = () => screen.getByRole('textbox', { name: t('form.name') });

  it('kept after a lost answer, new for a changed body and for the next create', async () => {
    lostCreates = 2;
    let user = await fillForm(objWithUv());
    await save(user, 1);
    await screen.findByRole('alert');
    await save(user, 2);
    expect(keys()[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys()[1]).toBe(keys()[0]);
    await screen.findByRole('alert');
    await user.type(name(), ' 2');
    await save(user, 3);
    expect(keys()[2]).not.toBe(keys()[1]);
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9'));
    cleanup();
    user = await fillForm(objWithUv());
    await user.type(name(), ' 2');
    await save(user, 4);
    expect(keys()[3]).not.toBe(keys()[2]);
  });

  it('kept while the accepted processing has no outcome: the create is accepted, then following it breaks off', async () => {
    processingState = 'queued';
    const user = await fillForm(objWithUv());
    const brokenOff = { reason: 'superseded' as const, operation: undefined };
    vi.mocked(followOperation).mockResolvedValueOnce(brokenOff).mockResolvedValueOnce(brokenOff);
    await save(user, 1);
    await screen.findByRole('alert');
    await save(user, 2);
    expect(keys()[1]).toBe(keys()[0]);
  });

  it('new after the processing failed: a retry is not answered with the failed operation', async () => {
    processingState = 'failed';
    const user = await fillForm(objWithUv());
    await save(user, 1);
    await screen.findByRole('alert');
    await save(user, 2);
    expect(keys()[1]).not.toBe(keys()[0]);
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

  it('the edit page says "everything is saved" only while there is nothing unsaved', async () => {
    publishAnswers = [json({ type: 'x', title: 'x', status: 503, code: 'SERVICE_UNAVAILABLE' }, 503)];
    const user = await fillForm(objWithUv());
    await user.click(screen.getByRole('button', { name: t('form.publish') }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9/edit'));
    expect(await screen.findByText(t('form.publishFailed.title'))).toBeTruthy();
    const sentence = () => screen.queryByText(t('form.publishFailed.text'), { exact: false });
    expect(sentence()).toBeTruthy();

    await user.type(screen.getByRole('textbox', { name: t('form.name') }), '!');
    expect(screen.getByText(t('form.publishFailed.title'))).toBeTruthy();
    expect(sentence()).toBeNull();
    await user.type(screen.getByRole('textbox', { name: t('form.name') }), '{Backspace}');
    expect(sentence()).toBeTruthy();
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

describe('a failed publish after a saved edit (#525)', () => {
  const nameField = () => screen.findByRole<HTMLInputElement>('textbox', { name: t('form.name') });
  const press = (user: ReturnType<typeof userEvent.setup>, key: string) =>
    user.click(screen.getByRole('button', { name: t(key) }));
  const where = () => screen.getByTestId('where').textContent;
  const sent = <T,>(method: string, path: string) =>
    api.mock.calls
      .filter(([u, init]) => (init?.method ?? 'GET') === method && new URL(String(u), 'https://app').pathname === path)
      .map(([, init]) => JSON.parse(String(init?.body)) as T);
  const puts = () => sent<{ version: number; name: string; files?: SentFile }>('PUT', '/api/models/m9');
  const publishVersions = () => sent<{ version: number }>('POST', '/api/models/m9/publish').map((b) => b.version);
  const refused = () => json({ type: 'x', title: 'x', status: 422, code: 'VALIDATION_FAILED' }, 422);
  const lost = () => Promise.reject(new TypeError('Failed to fetch'));
  const sentence = () => screen.queryByText(t('form.publishFailed.text'), { exact: false });
  /** `unsaved`: the form holds something the server does not, so "everything is saved" is not said. */
  const failureShown = async ({ unsaved = false } = {}) => {
    expect(await screen.findByText(t('form.publishFailed.title'))).toBeTruthy();
    expect(sentence() === null).toBe(unsaved);
    expect(screen.queryByText(t('form.saveFailed'))).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(where()).toBe('/models/m9/edit');
  };
  const open = async (queryClient = shellQueryClient()) => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit', queryClient));
    await nameField();
    return user;
  };
  const rename = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    await user.clear(await nameField());
    await user.type(await nameField(), name);
  };
  const addImage = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, png(name));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: t('form.publish') })).toHaveProperty('disabled', false),
    );
    await waitFor(() => expect(document.body.textContent).toContain(name));
  };
  beforeEach(() => window.history.replaceState(null, '', '/models/m9/edit'));
  afterEach(() => window.history.replaceState(null, '', '/'));

  it.each([
    ['refused (422)', () => refused()],
    ['lost on the network', () => lost],
  ])('publish %s: says the model is saved; publishing again needs no save and no conflict', async (_, answer) => {
    publishAnswers = [answer()];
    const user = await open();
    await rename(user, 'Nová koule');
    await press(user, 'form.publish');
    await failureShown();

    await press(user, 'form.publish');
    await waitFor(() => expect(where()).toBe('/models/m9'));
    expect(puts().map((p) => p.version)).toEqual([1]);
    expect(publishVersions()).toEqual([2, 2]);
  });

  it('keeps what was typed while the requests ran and saves it over the stored version', async () => {
    let fail!: (response: Response) => void;
    publishAnswers = [() => new Promise<Response>((resolve) => (fail = resolve))];
    const user = await open();
    await rename(user, 'Nová koule');
    await press(user, 'form.publish');
    await waitFor(() => expect(publishVersions()).toEqual([2]));
    await user.type(await nameField(), ' 2');
    await act(async () => fail(refused()));
    await failureShown({ unsaved: true });
    const reason = problemMessage(i18n, { code: 'VALIDATION_FAILED' });
    expect(screen.getByText(reason)).toBeTruthy();

    // The next keystroke loses neither the typed text nor the notice, and leaves the announced region as it is.
    const announced: MutationRecord[] = [];
    const observer = new MutationObserver((records) => announced.push(...records));
    observer.observe(screen.getByText(reason).closest('[role="alert"]')!, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    await user.type(await nameField(), '3');
    announced.push(...observer.takeRecords());
    observer.disconnect();
    expect(announced).toEqual([]);
    expect(screen.getByText(t('form.publishFailed.title'))).toBeTruthy();
    expect(screen.getByText(reason)).toBeTruthy();
    expect(sentence()).toBeNull();
    expect(await nameField()).toHaveProperty('value', 'Nová koule 23');

    await press(user, 'form.save');
    await waitFor(() => expect(where()).toBe('/models/m9'));
    expect(puts().map((p) => [p.version, p.name])).toEqual([
      [1, 'Nová koule'],
      [2, 'Nová koule 23'],
    ]);
  });

  it('does not send files already stored again; a later change of files sends the new tree', async () => {
    publishAnswers = [refused(), refused()];
    const user = await open();
    await addImage(user, 'prvni.png');
    await press(user, 'form.publish');
    await failureShown();
    const first = puts()[0]!.files!;
    expect(first.relatedFiles).toHaveLength(1);

    await rename(user, 'Jiná koule');
    await press(user, 'form.publish');
    await waitFor(() => expect(publishVersions()).toEqual([2, 3]));
    await failureShown();
    expect(puts()[1]).not.toHaveProperty('files');

    await addImage(user, 'druhy.png');
    await press(user, 'form.save');
    await waitFor(() => expect(where()).toBe('/models/m9'));
    expect(puts().map((p) => p.version)).toEqual([1, 2, 3]);
    expect(puts()[2]!.files!.relatedFiles).toHaveLength(2);
    expect(puts()[2]!.files!.relatedFiles![0]).toEqual(first.relatedFiles![0]);
  });

  it('the stored model cannot be read back: the edit is still remembered', async () => {
    const user = await open();
    const answer = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) => {
      if ((init?.method ?? 'GET') === 'PUT') {
        const response = await answer(input, init);
        api.mockImplementationOnce(lost);
        return response;
      }
      return answer(input, init);
    });
    try {
      await addImage(user, 'prvni.png');
      await press(user, 'form.publish');
      await failureShown();
      expect(publishVersions()).toEqual([]);

      await press(user, 'form.publish');
      await waitFor(() => expect(where()).toBe('/models/m9'));
      expect(puts().map((p) => p.version)).toEqual([1]);
      expect(publishVersions()).toEqual([2]);
    } finally {
      api.mockImplementation(answer);
    }
  });

  it('someone else’s change after the failed publish still opens the conflict dialog', async () => {
    publishAnswers = [refused()];
    const user = await open();
    await rename(user, 'Nová koule');
    await press(user, 'form.publish');
    await failureShown();

    server = { ...server, name: 'Koule od Dany', version: 3 };
    await rename(user, 'Moje koule');
    await press(user, 'form.save');
    await screen.findByRole('alertdialog', { name: t('conflict.title') });
    expect(server.name).toBe('Koule od Dany');
    await press(user, 'conflict.reload');
    await waitFor(async () => expect(await nameField()).toHaveProperty('value', 'Koule od Dany'));
    expect(screen.queryByText(t('form.publishFailed.title'))).toBeNull();
  });

  it('after leaving, the form reads the current version', async () => {
    publishAnswers = [refused()];
    const queryClient = shellQueryClient();
    const user = await open(queryClient);
    await rename(user, 'Nová koule');
    await press(user, 'form.publish');
    await failureShown();
    await press(user, 'common.cancel');
    await waitFor(() => expect(where()).toBe('/models/m9'));
    cleanup();

    server = { ...server, name: 'Koule od Dany', version: 3 };
    const again = await open(queryClient);
    expect(await nameField()).toHaveProperty('value', 'Koule od Dany');
    await rename(again, 'Koule 4');
    await press(again, 'form.save');
    await waitFor(() => expect(where()).toBe('/models/m9'));
    expect(puts().map((p) => p.version)).toEqual([1, 3]);
  });

  /** Changes what the fake server does around one request, for the rest of the test. */
  const around = (
    change: (method: string, path: string, next: () => Promise<Response>) => Promise<Response> | undefined,
  ) => {
    const real = api.getMockImplementation()!;
    api.mockImplementation((input, init) => {
      const next = () => real(input, init);
      return change(init?.method ?? 'GET', new URL(String(input), 'https://app').pathname, next) ?? next();
    });
    return () => api.mockImplementation(real);
  };
  const notice = () => screen.queryByText(t('form.publishFailed.title'));

  it('someone else saves before the stored model is read back: their change is not overwritten', async () => {
    publishAnswers = [refused()];
    const user = await open();
    const restore = around((method, path) => {
      if (method === 'GET' && path === '/api/models/m9' && server.version === 2)
        server = { ...server, name: 'Koule od Dany', version: 3 };
      return undefined;
    });
    try {
      await rename(user, 'Moje koule');
      await press(user, 'form.publish');
      await failureShown();

      await press(user, 'form.save');
      await screen.findByRole('alertdialog', { name: t('conflict.title') });
      expect(puts().map((p) => p.version)).toEqual([1, 2]);
      expect(server.name).toBe('Koule od Dany');
    } finally {
      restore();
    }
  });

  it('takes the stored model from the server: the next impact preview knows the textures of the new files', async () => {
    publishAnswers = [refused()];
    const user = await open();
    const restore = around((method, path, next) => {
      if (method === 'PUT')
        return next().then((response) => {
          const texture = { id: 'tx1', textureFileId: 'tx1', name: 'Kůže', areas: [] };
          server = { ...server, otherTextures: [texture] } as typeof server;
          return response;
        });
      if (path === '/api/models/m9/impact' && server.version > 1)
        return Promise.resolve(
          json({
            quizzes: [],
            chapters: [],
            relinked: [],
            removed: [{ textureId: 'tx1', areaId: 'a1', name: 'Hlavice' }],
            added: [],
          }),
        );
      return undefined;
    });
    try {
      await addImage(user, 'prvni.png');
      await press(user, 'form.publish');
      await failureShown();

      await addImage(user, 'druhy.png');
      await press(user, 'form.save');
      const dialog = await screen.findByRole('alertdialog', { name: t('form.impact.title') });
      expect(dialog.textContent).toContain(t('form.impact.removed.area', { name: 'Hlavice', texture: 'Kůže' }));
    } finally {
      restore();
    }
  });

  it('outer whitespace, stored or typed, is not a change', async () => {
    server = { ...model, name: ' Koule ', studentDescription: 'Popis\n' };
    const user = await open();
    await user.type(await nameField(), '  ');
    await user.type(screen.getByRole('textbox', { name: t('form.description') }), '  ');
    await press(user, 'form.publish');
    await waitFor(() => expect(where()).toBe('/models/m9'));
    expect(puts()).toEqual([]);
    cleanup();

    server = { ...model, name: ' Koule ', studentDescription: 'Popis\n' };
    const again = await open();
    // The leave guard's own question: false = something unsaved would be lost.
    const nothingToLose = () => window.dispatchEvent(new Event(LEAVE_GUARD_CHECK_EVENT, { cancelable: true }));
    expect(nothingToLose()).toBe(true);
    await again.type(await nameField(), '  ');
    await again.type(screen.getByRole('textbox', { name: t('form.description') }), '  ');
    expect(nothingToLose()).toBe(true);
    await again.type(await nameField(), 'x');
    expect(nothingToLose()).toBe(false);
  });

  it('a publish that fails again still says the model is saved, with the reason', async () => {
    publishAnswers = [refused(), refused()];
    const emit = vi.spyOn(events, 'emit');
    try {
      const user = await open();
      await rename(user, 'Nová koule');
      await press(user, 'form.publish');
      await failureShown();
      expect(emit.mock.calls).toEqual([['content:changed', { kind: 'model', id: 'm9' }]]);
      expect(screen.getByText(problemMessage(i18n, { code: 'VALIDATION_FAILED' }))).toBeTruthy();

      await press(user, 'form.publish');
      await waitFor(() => expect(publishVersions()).toEqual([2, 2]));
      await failureShown();
    } finally {
      emit.mockRestore();
    }
  });

  it('the description and the orientation belong to the stored model', async () => {
    const user = await open();
    // The model cannot be read back, so what the form remembers is what it sent.
    const restore = around((method, _, next) => {
      if (method !== 'PUT') return undefined;
      return next().then((response) => {
        api.mockImplementationOnce(lost);
        return response;
      });
    });
    try {
      await user.type(screen.getByRole('textbox', { name: t('form.description') }), 'Můj popis');
      await press(user, 'form.orientation.set');
      await press(user, 'form.publish');
      await failureShown();

      await press(user, 'form.publish');
      await waitFor(() => expect(where()).toBe('/models/m9'));
      expect(puts()).toHaveLength(1);
    } finally {
      restore();
    }
  });

  type User = ReturnType<typeof userEvent.setup>;
  const refusedPublish = async () => {
    publishAnswers = [refused()];
    const user = await open();
    await rename(user, 'Nová koule');
    await press(user, 'form.publish');
    await failureShown();
    return user;
  };
  const description = () => screen.getByRole('textbox', { name: t('form.description') });

  it.each<[string, (user: User) => Promise<unknown>, (user: User) => Promise<unknown>]>([
    ['the name', async (u) => u.type(await nameField(), '!'), async (u) => u.type(await nameField(), '{Backspace}')],
    ['the description', (u) => u.type(description(), '!'), (u) => u.type(description(), '{Backspace}')],
    ['the orientation', (u) => press(u, 'form.orientation.set'), (u) => press(u, 'form.orientation.clear')],
    ['the files', (u) => addImage(u, 'prvni.png'), (u) => u.click(screen.getByRole('button', { name: /prvni\.png/ }))],
  ])('a change of %s hides "everything is saved", undoing it brings it back', async (_, change, undo) => {
    const user = await refusedPublish();

    await change(user);
    expect(notice()).toBeTruthy();
    expect(sentence()).toBeNull();
    await undo(user);
    expect(notice()).toBeTruthy();
    expect(sentence()).toBeTruthy();
  });

  it('a file still being checked is not "saved"', async () => {
    const user = await refusedPublish();
    vi.mocked(followOperation).mockImplementationOnce(() => new Promise(() => {}));
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, png('pomaly.png'));
    await screen.findByText(t('file.status.checking'));
    expect(notice()).toBeTruthy();
    expect(sentence()).toBeNull();
  });

  it('a file no save would take is not "saved"', async () => {
    const user = await refusedPublish();
    const csv = new File(['#00ff00;Tělo\n'], 'bez-textury.csv');
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, csv);
    await waitFor(() => expect(screen.getAllByText(t('file.status.clean'))).toHaveLength(1));
    expect(notice()).toBeTruthy();
    expect(sentence()).toBeNull();
  });

  it('the notice is not next to "could not be saved"; it is back when that is gone', async () => {
    const user = await refusedPublish();
    const restore = around((_, path) => (path === '/api/models/m9/impact' ? lost() : undefined));
    try {
      await addImage(user, 'prvni.png');
      await press(user, 'form.save');
      expect(await screen.findByText(t('form.saveFailed'))).toBeTruthy();
      expect(notice()).toBeNull();
    } finally {
      restore();
    }

    // The preview works now and asks; going back saves nothing, so publishing has still failed.
    const asks = around((_, path) =>
      path === '/api/models/m9/impact'
        ? Promise.resolve(
            json({
              quizzes: [],
              chapters: [],
              relinked: [],
              removed: [{ textureId: 'tx', areaId: 'a', name: 'Hlavice' }],
              added: [],
            }),
          )
        : undefined,
    );
    try {
      await press(user, 'form.save');
      await press(user, 'form.impact.back');
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(screen.queryByText(t('form.saveFailed'))).toBeNull();
      expect(notice()).toBeTruthy();
    } finally {
      asks();
    }
  });

  it('publishing again drops the earlier notice: a conflict is all that is said', async () => {
    publishAnswers = [refused()];
    const user = await open();
    await rename(user, 'Nová koule');
    await press(user, 'form.publish');
    await failureShown();

    server = { ...server, version: 3 };
    await press(user, 'form.publish');
    await screen.findByRole('alertdialog', { name: t('conflict.title') });
    expect(notice()).toBeNull();
  });

  it('an edit of a published model is only saved: there is nothing left to publish', async () => {
    server = { ...model, state: 'published' };
    const user = await open();
    await rename(user, 'Nová koule');
    await press(user, 'form.publish');
    await waitFor(() => expect(where()).toBe('/models/m9'));
    expect(puts().map((p) => p.version)).toEqual([1]);
    expect(publishVersions()).toEqual([]);
  });
});
