// @vitest-environment jsdom
// The upload form as the teacher uses it (DEVCR-M2-7 MAJOR 3/4): the real form, @mish/auth with a fake Keycloak and
// the real generated client over a fake API (fetch). Only the upload transport is replaced: uploadFile (XHR) answers
// with a file-check operation and its stream ends clean at once.
import { fireEvent, act, cleanup, configure, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { focusManager, onlineManager } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import { getGetModelQueryKey, getGetModelQueryOptions } from '@mish/api-client/models';
import { followOperation, uploadFile } from '@mish/api-client';
import { getAuthClient } from '@mish/auth';
import { problemMessage, type I18n } from '@mish/i18n';
import { LEAVE_GUARD_CHECK_EVENT } from '@mish/ui/leave-guard';
import { SAME_PAGE_STATE } from '@mish/ui/page';
import { showToast } from '@mish/ui/toast';
import { fakeAuth, tokensFor } from '../auth';
import { handleAreaColorRequest, type AreaColorRequest } from '../../src/form/areaColors.core';
import {
  events,
  goTo,
  loadI18n,
  remote,
  shellQueryClient,
  browserRemote,
  followFragment,
  browserStep,
} from '../render';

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

// #234: the toast entry is a light stand-in that loads the queue on the first toast; the notice is judged by the call.
vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  });
/** MOD-052: with the origin said, publishing asks only about the warnings a test is about. */
const origin = { author: 'Jan Novák', source: null, license: 'CC0 1.0' };
const model = {
  origin,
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
/** #646: the next creates are stored and their answers lost; a stored key is answered without storing again. */
let lostAnswers = 0;
const created = new Set<string>();
/** #737: a stored key has no stored answer: it is answered with the id of the operation only. */
let answerUnstored = false;
const api = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  if (method === 'POST' && url.pathname === '/api/models' && lostCreates > 0) {
    lostCreates--;
    throw new TypeError('Failed to fetch');
  }
  if (method === 'POST' && url.pathname === '/api/models') {
    const { files, ...body } = JSON.parse(String(init?.body)) as { name: string; files: SentFile };
    const key = new Headers(init?.headers).get('Idempotency-Key')!;
    if (!created.has(key))
      server = { ...server, ...body, state: 'draft', version: 1, model: storedFile(files) as typeof model.model };
    const repeated = created.has(key);
    created.add(key);
    if (repeated && answerUnstored)
      return json({ type: 'x', title: 'x', status: 409, code: 'REQUEST_ALREADY_DONE', params: { id: 'proc' } }, 409);
    if (lostAnswers > 0) {
      lostAnswers--;
      throw new TypeError('Failed to fetch');
    }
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
  }
  if (method === 'GET' && url.pathname === '/api/operations/proc') {
    const resource = { type: 'model', id: 'm9' };
    return json({ id: 'proc', kind: 'model-processing', state: processingState, created: 'x', resource });
  }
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
  lostAnswers = 0;
  answerUnstored = false;
  created.clear();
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
  await fillOrigin(user);
  return user;
}

async function fillOrigin(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByRole('textbox', { name: t('form.origin.author') }), origin.author);
  await user.click(screen.getByRole('button', { name: new RegExp(t('form.origin.licence')) }));
  await user.click(await screen.findByRole('option', { name: origin.license }));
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

// #676: signing out asks every form before it drops anything.
/** The findings are listed only when asked (CH-059). */
const openList = async () => {
  const toggle = await screen.findByRole('button', { name: t('check.list') });
  if (toggle.getAttribute('aria-expanded') === 'false') await userEvent.click(toggle);
};

describe('the bar of an empty form', () => {
  it('counts no files while there is none', async () => {
    render(remote(i18n, '/models/new'));
    const bar = await screen.findByRole('region', { name: t('form.bar') });
    expect(bar.textContent).not.toContain(t('form.files', { count: 0, size: '' }).replace(/ · $/, ''));
  });
});

describe("#993: someone else's model", () => {
  it('is the card of a whole-page state, its title the h1, with the way back to the model', async () => {
    server = { ...server, ownerId: 'dana-sub' };
    render(remote(i18n, '/models/m9/edit', shellQueryClient()));
    const back = await screen.findByRole('link', { name: t('edit.backToDetail') });
    expect(back.closest('[data-error-view="forbidden"]')).not.toBeNull();
  });
});

describe('what signing out would lose', () => {
  const unsaved = () => !window.dispatchEvent(new Event(LEAVE_GUARD_CHECK_EVENT, { cancelable: true }));

  it('a running upload, chosen with nothing else typed', async () => {
    vi.mocked(uploadFile).mockImplementationOnce(() => new Promise(() => undefined));
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    await screen.findByRole('textbox', { name: t('form.name') });
    expect(unsaved()).toBe(false);
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, objWithUv());
    expect(unsaved()).toBe(true);
  });
});

describe('the origin of the work (MOD-052)', () => {
  it('a model saved as typed carries it; without author or licence publishing asks, saving a draft does not', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'Koule');
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, objWithUv());
    await screen.findByText(t('file.status.clean'));
    await user.click(screen.getByRole('button', { name: t('form.publish') }));
    const asked = await screen.findByRole('alertdialog', { name: t('form.warningsDialog.title') });
    expect(within(asked).getByText(t('check.ORIGIN_MISSING'))).toBeTruthy();
    await user.click(within(asked).getByRole('button', { name: t('form.warningsDialog.back') }));
    await user.type(screen.getByRole('textbox', { name: t('form.origin.author') }), ' Jan Novák ');
    await user.click(screen.getByRole('button', { name: new RegExp(t('form.origin.licence')) }));
    await user.click(await screen.findByRole('option', { name: t('form.origin.other') }));
    await user.type(screen.getByRole('textbox', { name: t('form.origin.otherText') }), 'Jen pro výuku');
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    const sent = () =>
      api.mock.calls.filter(([url, init]) => String(url).endsWith('/api/models') && init?.method === 'POST');
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(JSON.parse(String(sent()[0]![1]!.body))).toMatchObject({
      origin: { author: 'Jan Novák', source: null, license: 'Jen pro výuku' },
    });
  });

  const edited = () =>
    api.mock.calls
      .filter(([url, init]) => String(url).endsWith('/api/models/m9') && init?.method === 'PUT')
      .map(([, init]) => JSON.parse(String(init!.body)) as Record<string, unknown>);
  const openStored = async () => {
    server = model;
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    return user;
  };

  it('clearing the stored origin of an existing model sends `origin: null`', async () => {
    const user = await openStored();
    await user.clear(screen.getByRole('textbox', { name: t('form.origin.author') }));
    await user.click(screen.getByRole('button', { name: new RegExp(t('form.origin.licence')) }));
    await user.click(await screen.findByRole('option', { name: t('form.origin.none') }));
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(edited()).toHaveLength(1));
    expect(edited()[0]).toMatchObject({ origin: null });
  });

  it('a change of the origin alone is a change and is sent', async () => {
    const user = await openStored();
    await user.type(screen.getByRole('textbox', { name: t('form.origin.source') }), 'Atlas');
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(edited()).toHaveLength(1));
    expect(edited()[0]).toMatchObject({ origin: { ...origin, source: 'Atlas' } });
  });

  it.each([
    [
      'both: to the author of the work',
      '',
      false,
      () => screen.getByRole('textbox', { name: t('form.origin.author') }),
    ],
    [
      'only the licence: to the licence',
      'Jan Novák',
      false,
      () => screen.getByRole('button', { name: new RegExp(t('form.origin.licence')) }),
    ],
    [
      'only the text of another licence: to that text',
      'Jan Novák',
      true,
      () => screen.getByRole('textbox', { name: t('form.origin.otherText') }),
    ],
  ])('"Přejít" of the missing origin goes to what is missing, %s', async (_name, author, other, field) => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'Koule');
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, objWithUv());
    await screen.findByText(t('file.status.clean'));
    if (author) await user.type(screen.getByRole('textbox', { name: t('form.origin.author') }), author);
    if (other) {
      await user.click(screen.getByRole('button', { name: new RegExp(t('form.origin.licence')) }));
      await user.click(await screen.findByRole('option', { name: t('form.origin.other') }));
    }
    await openList();
    const item = screen.getByText(t('check.ORIGIN_MISSING')).closest('li')!;
    await user.click(within(item).getByRole('button', { name: t('check.goTo') }));
    await waitFor(() => expect(document.activeElement).toBe(field()));
  });

  it('the question before publishing says nothing about students: they do not meet a missing origin', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'Koule');
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, objWithUv());
    await screen.findByText(t('file.status.clean'));
    await user.click(screen.getByRole('button', { name: t('form.publish') }));
    const asked = await screen.findByRole('alertdialog', { name: t('form.warningsDialog.title') });
    expect(asked.textContent).toContain('Model jde publikovat, ale má 1 upozornění.');
  });
});

describe('publishing with warnings (#46): "Publikovat model s upozorněními?"', () => {
  it('asks first; Zpět k úpravám saves nothing; Uložit koncept creates without publishing', async () => {
    const user = await fillForm(objWithoutUv());
    await user.click(screen.getByRole('button', { name: t('form.publish') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('form.warningsDialog.title') });
    expect(dialog.textContent).toContain(t('check.OBJ_WITHOUT_TEXTURE_COORDS', { file: 'koule.obj' }));
    // #681: read on opening with the warnings and how many there are.
    const read = (dialog.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent)
      .join(' ');
    expect(read).toContain(t('form.warningsDialog.text', { count: 1 }));
    expect(read).toContain(t('check.OBJ_WITHOUT_TEXTURE_COORDS', { file: 'koule.obj' }));
    expect(read).toContain('má 1 upozornění.');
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

  it('"Uložit koncept" of the dialog puts the keyboard on the draft button that waits (#764)', async () => {
    const user = await fillForm(objWithoutUv());
    const real = api.getMockImplementation()!;
    onTestFinished(() => void api.mockImplementation(real));
    let answer!: (response: Response) => void;
    api.mockImplementation((input, init) =>
      init?.method === 'POST' && String(input).endsWith('/api/models')
        ? new Promise<Response>((resolve) => (answer = resolve))
        : real(input, init),
    );
    await user.click(screen.getByRole('button', { name: t('form.publish') }));
    await screen.findByRole('alertdialog', { name: t('form.warningsDialog.title') });
    await user.click(screen.getAllByRole('button', { name: t('form.saveDraft') }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-save-button="draft"]')));
    // The save ends here: one still waiting gives up after 90 s, inside whatever test runs then.
    await act(async () => answer(json({ type: 'x', title: 'x', status: 422, code: 'VALIDATION_FAILED' }, 422)));
    expect(await screen.findByText(t('form.saveFailed'))).toBeTruthy();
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

  it('kept after a lost answer, also for a changed body; new for the next create', async () => {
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
    expect(keys()[2]).toBe(keys()[0]);
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9'));
    cleanup();
    user = await fillForm(objWithUv());
    await user.type(name(), ' 2');
    await save(user, 4);
    expect(keys()[3]).not.toBe(keys()[2]);
  });

  it('a create that cannot be found out: the title claims no more than the text', async () => {
    lostCreates = 2;
    const user = await fillForm(objWithUv());
    await save(user, 1);
    await screen.findByRole('alert');
    await save(user, 2);
    expect(await screen.findByText(t('form.createUnknown.text'))).toBeTruthy();
    expect(screen.getByText(t('form.left.saveUnknown'))).toBeTruthy();
    expect(screen.queryByText(t('form.saveFailed'))).toBeNull();
  });

  const bodies = (method: string, path: string) =>
    api.mock.calls
      .filter(([u, i]) => i?.method === method && new URL(String(u), 'https://app').pathname === path)
      .map(([, i]) => JSON.parse(String(i?.body)) as Record<string, unknown>);

  async function loseCreate() {
    lostAnswers = 1;
    const user = await fillForm(objWithUv());
    await save(user, 1);
    await screen.findByRole('alert');
    return user;
  }

  it('#646: a stored create without an answer, then a changed name: it is the edit of that one model', async () => {
    const user = await loseCreate();
    await user.type(name(), ' 2');
    await save(user, 2);
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9'));
    expect(keys()[1]).toBe(keys()[0]);
    expect(bodies('POST', '/api/models')[1]).toEqual(bodies('POST', '/api/models')[0]);
    // The files are the stored ones: not sent again.
    expect(bodies('PUT', '/api/models/m9')).toEqual([
      { name: 'Koule 2', studentDescription: null, orientation: null, origin, version: 1 },
    ]);
  });

  it('MOD-052: a stored create without an answer, then the origin cleared: the edit deletes the stored one', async () => {
    const user = await loseCreate();
    await user.clear(screen.getByRole('textbox', { name: t('form.origin.author') }));
    await user.click(screen.getByRole('button', { name: new RegExp(t('form.origin.licence')) }));
    await user.click(await screen.findByRole('option', { name: t('form.origin.none') }));
    await save(user, 2);
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9'));
    expect(bodies('PUT', '/api/models/m9')).toEqual([
      { name: 'Koule', studentDescription: null, orientation: null, origin: null, version: 1 },
    ]);
  });

  it('#737: a repeat answered REQUEST_ALREADY_DONE: the operation is read and the change is the edit', async () => {
    answerUnstored = true;
    const user = await loseCreate();
    await user.type(name(), ' 2');
    await save(user, 2);
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9'));
    expect(calls('POST', '/api/models')).toBe(2);
    expect(calls('GET', '/api/operations/proc')).toBe(1);
    expect(bodies('PUT', '/api/models/m9')).toEqual([
      { name: 'Koule 2', studentDescription: null, orientation: null, origin, version: 1 },
    ]);
  });

  it('#646: a file added after the lost answer is sent with the edit', async () => {
    const user = await loseCreate();
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, png('kost.png'));
    await waitFor(() => expect(screen.getAllByText(t('file.status.clean'))).toHaveLength(2));
    await save(user, 2);
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9'));
    expect(bodies('PUT', '/api/models/m9')).toEqual([expect.objectContaining({ version: 1 })]);
    expect(JSON.stringify(bodies('PUT', '/api/models/m9')[0]!['files'])).toContain('chk');
    expect(JSON.stringify(bodies('PUT', '/api/models/m9')[0]!['files'])).toContain('"name":"kost"');
  });

  it('#646: changed by someone else since: a conflict over version 1, the text stays', async () => {
    const user = await loseCreate();
    server = { ...server, name: 'Od Dany', version: 2 };
    await user.type(name(), ' 2');
    await save(user, 2);
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    expect(bodies('PUT', '/api/models/m9')).toEqual([expect.objectContaining({ version: 1 })]);
    expect(screen.getByRole('textbox', { name: t('form.name'), hidden: true })).toHaveProperty('value', 'Koule 2');
    await user.click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
    await waitFor(() => expect(name()).toHaveProperty('value', 'Od Dany'));
  });

  it.each([' 2', ''])(
    '#646: the model was deleted meanwhile (name typed on: "%s"): it says so, the files go again, the next save creates',
    async (typed) => {
      const user = await loseCreate();
      if (typed) await user.type(name(), typed);
      api.mockImplementationOnce(api.getMockImplementation()!);
      api.mockImplementationOnce(async () => json({ type: 'x', title: 'x', status: 404, code: 'NOT_FOUND' }, 404));
      vi.mocked(showToast).mockClear();
      const sentBefore = vi.mocked(uploadFile).mock.calls.length;
      await save(user, 2);
      expect(await screen.findByText(t('form.createStale.text'))).toBeTruthy();
      expect(showToast).not.toHaveBeenCalled();
      expect(screen.getByTestId('where').textContent).toBe('/models/new');
      expect(bodies('PUT', '/api/models/m9')).toEqual([]);
      // The first create used the uploads up: the same files are sent once more.
      expect(vi.mocked(uploadFile).mock.calls.length).toBe(sentBefore + 1);
      await save(user, 3);
      expect(keys()[2]).not.toBe(keys()[0]);
      const sent = bodies('POST', '/api/models') as { name: string; files: { uploadId: string } }[];
      expect(sent[2]!.files.uploadId).not.toBe(sent[0]!.files.uploadId);
      expect(sent[2]!.name).toBe(`Koule${typed}`);
    },
  );

  it('#646: the model deleted meanwhile: every chosen file goes again, not only the first', async () => {
    lostAnswers = 1;
    const user = await fillForm(objWithUv());
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, png('kost.png'));
    await waitFor(() => expect(screen.getAllByText(t('file.status.clean'))).toHaveLength(2));
    await save(user, 1);
    await screen.findByRole('alert');
    api.mockImplementationOnce(api.getMockImplementation()!);
    api.mockImplementationOnce(async () => json({ type: 'x', title: 'x', status: 404, code: 'NOT_FOUND' }, 404));
    const sentBefore = vi.mocked(uploadFile).mock.calls.length;
    await save(user, 2);
    await screen.findByText(t('form.createStale.text'));
    expect(vi.mocked(uploadFile).mock.calls.length).toBe(sentBefore + 2);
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
    await openList();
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

describe('a colour of several areas (MOD-043)', () => {
  it('is named at the areas file with both areas, and the model is not saved', async () => {
    const user = await fillForm(objWithUv());
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, [
      png('femur.png'),
      png('parts1.png'),
      new File(['#ff0000;Hlavice\n#FF0000;Krček\n'], 'parts1.csv'),
    ]);
    const advice = t('check.CSV_COLOR_DUPLICATE_ADVICE');
    const names = 'Hlavice; Krček';
    const text = t('check.CSV_COLOR_DUPLICATE', { file: 'parts1.csv', color: '#ff0000', names, advice });
    await openList();
    expect(await screen.findByText(text)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    expect(calls('POST', '/api/models')).toBe(0);
  });
});

describe('a refused areas file (#909)', () => {
  const add = async (csv: string) => {
    const user = await fillForm(objWithUv());
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, [
      png('femur.png'),
      png('parts1.png'),
      new File([csv], 'parts1.csv'),
    ]);
    await screen.findByRole('list', { name: t('form.group.invalid') });
    await waitFor(() => expect(screen.getAllByText(t('file.status.clean'))).toHaveLength(3));
  };
  const missing = () => t('check.TEXTURE_WITHOUT_AREAS', { texture: 'parts1' });

  it.each([
    ['rows of a wrong format', '#ff0000;\n'],
    ['content that is not areas', 'Hlavice\n'],
    ['a colour of several areas', '#ff0000;Hlavice\n#ff0000;Krček\n'],
  ])('with %s is not followed by "the texture has no areas file", until it is removed', async (_, csv) => {
    await add(csv);
    expect(screen.queryByText(missing())).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: new RegExp(`^${t('file.remove')}\\s*parts1\\.csv$`) }));
    await openList();
    expect(await screen.findByText(missing())).toBeTruthy();
  });

  it('with several colours used twice says the advice once in its row and lists the colours below', async () => {
    await add('#ff0000;Hlavice\n#ff0000;Krček\n#00ff00;Tělo\n#00ff00;Hrbol\n');
    const row = within(screen.getByRole('list', { name: t('form.group.invalid') })).getAllByRole('listitem')[0]!;
    const advice = t('check.CSV_COLOR_DUPLICATE_ADVICE');
    expect(within(row).getByRole('alert').textContent).toBe(
      t('check.CSV_COLOR_DUPLICATE_ROW', { file: 'parts1.csv', count: 2, more: 'no', advice }),
    );
    expect(row.textContent!.split(advice)).toHaveLength(2);
    expect(
      within(row)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['#ff0000: Hlavice; Krček', '#00ff00: Tělo; Hrbol']);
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

describe('"Odejít bez uložení?" (board MStavy2)', () => {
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

describe('NAV-028: the words of the model form', () => {
  const words = () =>
    ['Uložit koncept', 'Uložit změny', 'Publikovat'].filter((name) => screen.queryByRole('button', { name }));
  afterEach(() => window.history.replaceState(null, '', '/'));

  it.each([
    ['draft', ['Uložit koncept', 'Publikovat']],
    ['published', ['Uložit změny']],
  ])('editing a %s model offers %s', async (state, offered) => {
    server = { ...model, state };
    window.history.replaceState(null, '', '/models/m9/edit');
    render(remote(i18n, '/models/m9/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    expect(words()).toEqual(offered);
  });

  it('asks about leaving like the other editors: Zůstat first, then Odejít bez uložení', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'Rozepsaný');
    await user.click(screen.getByRole('link', { name: 'Informace' }));
    const asked = await screen.findByRole('alertdialog', { name: 'Odejít bez uložení?' });
    const buttons = within(asked)
      .getAllByRole('button')
      .map((button) => button.textContent)
      .filter(Boolean);
    expect(buttons).toEqual(['Zůstat', 'Odejít bez uložení']);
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
    await act(() => queryClient.query(getGetModelQueryOptions('m9')));
    expect(await nameField()).toHaveProperty('value', 'Moje koule');
    expect(screen.getByRole('textbox', { name: t('form.description') })).toHaveProperty('value', 'Můj popis');
    expect(document.body.textContent).toContain('moje.png');

    // Without the new file: its impact preview is not under test here.
    await user.click(screen.getByRole('button', { name: /moje\.png/ }));
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await screen.findByRole('alertdialog', { name: t('conflict.title') });
    expect(putVersions()).toEqual([1]);
    await user.click(screen.getByRole('button', { name: t('conflict.reload') }));
    await waitFor(async () => expect(await nameField()).toHaveProperty('value', 'Koule od Dany'));

    await user.type(await nameField(), ' a moje');
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9'));
    expect(putVersions()).toEqual([1, 2]);
  });

  it.each([
    ['a save', 1],
    ['a version conflict', 2],
  ])('#559: after %s the detail’s old copy is gone, not shown again', async (_, version) => {
    const user = userEvent.setup();
    const queryClient = shellQueryClient();
    const listKey = ['/api/models', { page: 0 }];
    render(remote(i18n, '/models/m9/edit', queryClient));
    await user.type(await nameField(), ' 2');
    queryClient.setQueryData(getGetModelQueryKey('m9'), model);
    queryClient.setQueryData(listKey, { elements: [] });
    server = { ...model, version };
    // Whatever reads it after the write is held: only the copy from before could be shown.
    const usual = api.getMockImplementation()!;
    onTestFinished(() => void api.mockImplementation(usual));
    let written = false;
    api.mockImplementation(async (input, init) => {
      if (written && (init?.method ?? 'GET') === 'GET') return new Promise<Response>(() => undefined);
      written ||= init?.method === 'PUT';
      return usual(input, init);
    });
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(api.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(true));
    await waitFor(() => expect(queryClient.getQueryData(getGetModelQueryKey('m9'))).toBeUndefined());
    expect(queryClient.getQueryData(listKey)).toBeUndefined();
  });

  it.each([503, 404, 403])('after a conflict the read is answered %d: the form and its text stay', async (status) => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit', shellQueryClient()));
    await user.type(await nameField(), ' 2');
    server = { ...model, name: 'Koule od Dany', version: 2 };
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    const usual = api.getMockImplementation()!;
    onTestFinished(() => void api.mockImplementation(usual));
    api.mockImplementation(async (input, init) =>
      (init?.method ?? 'GET') === 'GET' && String(input).endsWith('/api/models/m9')
        ? json({ type: 'x', title: 'x', status, code: 'X' }, status)
        : usual(input, init),
    );
    await user.click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByText('not found')).toBeNull();
    expect(screen.getByRole('textbox', { name: t('form.name'), hidden: true })).toHaveProperty('value', 'Koule 2');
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
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9'));
    cleanup();
    render(remote(i18n, '/models/m9/edit', queryClient));
    expect(await nameField()).toHaveProperty('value', 'Koule 2!');
    await user.type(await nameField(), '!');
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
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
    await waitFor(() => expect(where()).toBe('/models/m9/edit'));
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

    await press(user, 'form.saveDraft');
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
    await press(user, 'form.saveDraft');
    await waitFor(() => expect(where()).toBe('/models/m9'));
    expect(puts().map((p) => p.version)).toEqual([1, 2, 3]);
    expect(puts()[2]!.files!.relatedFiles).toHaveLength(2);
    expect(puts()[2]!.files!.relatedFiles![0]).toEqual(first.relatedFiles![0]);
  });

  /** The publish is refused and the model cannot be read from then on. */
  const unreadableAfterRefusal = () => {
    publishAnswers = [refused()];
    const real = api.getMockImplementation()!;
    api.mockImplementation((input, init) =>
      (init?.method ?? 'GET') === 'GET' && publishVersions().length === 1 ? lost() : real(input, init),
    );
    return () => api.mockImplementation(real);
  };

  it('the stored model cannot be read back: the edit is still remembered', async () => {
    const user = await open();
    const restore = unreadableAfterRefusal();
    try {
      await addImage(user, 'prvni.png');
      await press(user, 'form.publish');
      await failureShown();

      await press(user, 'form.publish');
      await waitFor(() => expect(where()).toBe('/models/m9'));
      expect(puts().map((p) => p.version)).toEqual([1]);
      expect(publishVersions()).toEqual([2, 2]);
    } finally {
      restore();
    }
  });

  it('a saved edit is published without reading the model first', async () => {
    const user = await open();
    await rename(user, 'Nová koule');
    const reads = calls('GET', '/api/models/m9');
    publishAnswers = [
      () => {
        expect(calls('GET', '/api/models/m9')).toBe(reads);
        return Promise.resolve(refused());
      },
    ];
    await press(user, 'form.publish');
    await failureShown();
    await waitFor(() => expect(calls('GET', '/api/models/m9')).toBe(reads + 1));
  });

  /** The reads after the refused publish wait; `answer()` delivers what the server held when they were sent. */
  const heldReadsAfterRefusal = () => {
    publishAnswers = [refused()];
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => (answer = resolve));
    const real = api.getMockImplementation()!;
    api.mockImplementation((input, init) => {
      const response = real(input, init);
      const held = (init?.method ?? 'GET') === 'GET' && publishVersions().length === 1;
      return held ? gate.then(() => response) : response;
    });
    return { answer, restore: () => api.mockImplementation(real) };
  };

  it('the read after a refused publish does not hold the form, and a late answer does not move it back', async () => {
    const user = await open();
    const { answer, restore } = heldReadsAfterRefusal();
    try {
      await rename(user, 'Nová koule');
      await press(user, 'form.publish');
      await failureShown();

      publishAnswers = [refused()];
      await rename(user, 'Jiná koule');
      await press(user, 'form.publish');
      await waitFor(() => expect(publishVersions()).toEqual([2, 3]));
      await failureShown();
      await act(async () => {
        answer();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      await press(user, 'form.publish');
      await waitFor(() => expect(where()).toBe('/models/m9'));
      expect(publishVersions()).toEqual([2, 3, 3]);
    } finally {
      restore();
    }
  });

  it('a publish refused after the form was left reads nothing', async () => {
    let refuse!: () => void;
    publishAnswers = [() => new Promise<Response>((resolve) => (refuse = () => resolve(refused())))];
    const user = await open();
    await rename(user, 'Nová koule');
    await press(user, 'form.publish');
    await waitFor(() => expect(publishVersions()).toEqual([2]));
    await act(async () => void (await goTo('/models/new')));
    await screen.findByRole('heading', { level: 1, name: t('create.title') });
    const reads = calls('GET', '/api/models/m9');
    await act(async () => {
      refuse();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(calls('GET', '/api/models/m9')).toBe(reads);
  });

  it('someone else’s change after the failed publish still opens the conflict dialog', async () => {
    publishAnswers = [refused()];
    const user = await open();
    await rename(user, 'Nová koule');
    await press(user, 'form.publish');
    await failureShown();

    server = { ...server, name: 'Koule od Dany', version: 3 };
    await rename(user, 'Moje koule');
    await press(user, 'form.saveDraft');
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
    await press(user, 'form.discard');
    await waitFor(() => expect(where()).toBe('/models/m9'));
    cleanup();

    server = { ...server, name: 'Koule od Dany', version: 3 };
    const again = await open(queryClient);
    expect(await nameField()).toHaveProperty('value', 'Koule od Dany');
    await rename(again, 'Koule 4');
    await press(again, 'form.saveDraft');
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

      await press(user, 'form.saveDraft');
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
      await press(user, 'form.saveDraft');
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
    const restore = unreadableAfterRefusal();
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
      await press(user, 'form.saveDraft');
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
      await press(user, 'form.saveDraft');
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
    await press(user, 'form.save');
    await waitFor(() => expect(where()).toBe('/models/m9'));
    expect(puts().map((p) => p.version)).toEqual([1]);
    expect(publishVersions()).toEqual([]);
  });

  const conflict = () => screen.queryByRole('alertdialog', { name: t('conflict.title') });
  const done = () => waitFor(() => expect(where()).toBe('/models/m9'));

  describe('processing that did not finish after an accepted update (#563)', () => {
    const fake = api.getMockImplementation()!;
    afterEach(() => void api.mockImplementation(fake));
    type Outcome = 'failed' | 'superseded' | 'broken';
    const outcomes: Outcome[] = ['failed', 'superseded', 'broken'];
    /** The next save with files is accepted (a version more, the files as before) and its processing ends like this. */
    const processingEnds = (outcome: Outcome) => {
      const restore = around((method) => {
        if (method !== 'PUT') return undefined;
        restore();
        server = { ...server, version: server.version + 1 };
        const operation = { id: 'proc', kind: 'model-processing', state: 'queued', created: 'x' };
        if (outcome === 'failed')
          vi.mocked(followOperation).mockResolvedValueOnce({
            reason: 'finished',
            operation: { ...operation, kind: 'model-processing', state: 'failed' },
          });
        else if (outcome === 'superseded')
          vi.mocked(followOperation).mockResolvedValueOnce({ reason: 'superseded', operation: undefined });
        else vi.mocked(followOperation).mockRejectedValueOnce(new TypeError('Failed to fetch'));
        return Promise.resolve(json(operation, 202));
      });
    };
    const failedSave = async (outcome: Outcome) => {
      const user = await open();
      await addImage(user, 'prvni.png');
      processingEnds(outcome);
      await press(user, 'form.saveDraft');
      expect(await screen.findByText(failedTitle(outcome))).toBeTruthy();
      return user;
    };
    // The details were saved; only a processing that is known to have failed says so (#583).
    const failedTitle = (outcome: Outcome) =>
      outcome === 'failed' ? t('form.left.filesFailed') : t('form.saveFailed');
    const removeImage = (user: User) => user.click(screen.getByRole('button', { name: /prvni\.png/ }));

    it.each(outcomes)('%s: the next save goes on from the raised version, without a conflict', async (outcome) => {
      const user = await failedSave(outcome);
      await press(user, 'form.saveDraft');
      await done();
      expect(conflict()).toBeNull();
      expect(puts().map((p) => p.version)).toEqual([1, 2]);
      expect(puts()[1]!.files!.relatedFiles).toHaveLength(1);
    });

    it.each(outcomes)('%s: a change by someone else still opens the conflict dialog', async (outcome) => {
      const user = await failedSave(outcome);
      server = { ...server, name: 'Koule od Dany', version: 3 };
      await press(user, 'form.saveDraft');
      await screen.findByRole('alertdialog', { name: t('conflict.title') });
      expect(server.name).toBe('Koule od Dany');
    });

    it('failed: the files are still the old ones, so taking the new one away leaves only publishing', async () => {
      const user = await failedSave('failed');
      await removeImage(user);
      await press(user, 'form.publish');
      await done();
      expect(puts()).toHaveLength(1);
      expect(publishVersions()).toEqual([2]);
    });

    it('not known stays not known when the next processing fails', async () => {
      const user = await failedSave('superseded');
      processingEnds('failed');
      await press(user, 'form.saveDraft');
      await waitFor(() => expect(puts()).toHaveLength(2));
      expect(await screen.findByText(failedTitle('failed'))).toBeTruthy();
      await removeImage(user);
      await press(user, 'form.saveDraft');
      await done();
      expect(puts()[2]).toHaveProperty('files');
    });

    it('the accepted edit is announced as changed although its processing failed', async () => {
      const emit = vi.spyOn(events, 'emit');
      try {
        await failedSave('failed');
        expect(emit.mock.calls).toEqual([['content:changed', { kind: 'model', id: 'm9' }]]);
      } finally {
        emit.mockRestore();
      }
    });

    it.each([
      ['processing', true],
      ['ready', false],
    ])('a new file refused as unknown, the model is %s: says so only while it runs', async (state, running) => {
      const user = await failedSave('superseded');
      server = { ...server, processingState: state };
      const errors = [{ pointer: '/files', code: 'UPLOAD_UNKNOWN' }];
      // The server's answer while the earlier processing holds the upload.
      const restore = around((_, path) =>
        path === '/api/models/m9/impact'
          ? Promise.resolve(json({ type: 'x', title: 'x', status: 422, code: 'VALIDATION_FAILED', errors }, 422))
          : undefined,
      );
      await press(user, 'form.saveDraft');
      const text = (code: string) => screen.queryByText(problemMessage(i18n, { code }), { exact: false });
      const gone = () => screen.queryByText(t('form.fileGone.unnamed'));
      await waitFor(() => expect(running ? text('MODEL_PROCESSING') : gone()).toBeTruthy());
      expect(running ? gone() : text('MODEL_PROCESSING')).toBeNull();
      // #695: never "marked fields" with nothing marked.
      expect(text('VALIDATION_FAILED')).toBeNull();
      expect(puts()).toHaveLength(1);
      restore();
    });

    it('not known: the files are sent again, also when they look like the old ones', async () => {
      const user = await failedSave('superseded');
      await removeImage(user);
      await press(user, 'form.saveDraft');
      await done();
      expect(puts().map((p) => p.version)).toEqual([1, 2]);
      expect(puts()[1]!.files!.relatedFiles).toEqual([]);
    });
  });

  describe('a publish without an answer (#563)', () => {
    const network = () => Promise.reject(new TypeError('Failed to fetch'));
    const gateway = () => Promise.resolve(json({ type: 'x', title: 'x', status: 504, code: 'INTERNAL_ERROR' }, 504));
    const publishIt = () => (server = { ...server, state: 'published', version: server.version + 1 });
    /** The publish is stored, its answer does not arrive. */
    const storedButLost =
      (answer: () => Promise<Response> = network) =>
      () => {
        publishIt();
        return answer();
      };
    /** Reading the model fails from the first publish on (the read between a save and its publish still works). */
    const failReads = () =>
      around((method, path) =>
        method === 'GET' && path === '/api/models/m9' && publishVersions().length > 0 ? lost() : undefined,
      );
    const fake = api.getMockImplementation()!;
    afterEach(() => void api.mockImplementation(fake));
    const badge = (key: string) => screen.queryAllByText(t(key), { exact: true }).length > 0;
    const unknownShown = async () => {
      expect(await screen.findByText(t('form.publishUnknown.title'))).toBeTruthy();
      expect(badge('state.unknown')).toBe(true);
      expect(badge('state.draft')).toBe(false);
      expect(notice()).toBeNull();
    };

    const status = (code: number) => () =>
      Promise.resolve(json({ type: 'x', title: 'x', status: code, code: 'INTERNAL_ERROR' }, code));
    it.each([
      ['lost on the network', network],
      ['answered by the gateway', gateway],
      ['answered 500', status(500)],
      ['timed out (408)', status(408)],
    ])('stored, %s: the form finds it out and finishes', async (_, answer) => {
      publishAnswers = [storedButLost(answer)];
      const user = await open();
      await rename(user, 'Nová koule');
      await press(user, 'form.publish');
      await done();
      expect(puts().map((p) => p.version)).toEqual([1]);
      expect(publishVersions()).toEqual([2]);
    });

    it('stored, publishing an unchanged draft: finishes as well', async () => {
      publishAnswers = [storedButLost()];
      const user = await open();
      await press(user, 'form.publish');
      await done();
      expect(puts()).toEqual([]);
    });

    it('stored, text typed meanwhile: it stays unsaved and the next save takes the published version', async () => {
      let drop!: () => void;
      publishAnswers = [
        () =>
          new Promise<Response>((_, reject) => {
            publishIt();
            drop = () => reject(new TypeError('Failed to fetch'));
          }),
      ];
      const user = await open();
      await rename(user, 'Nová koule');
      await press(user, 'form.publish');
      await waitFor(() => expect(publishVersions()).toEqual([2]));
      await user.type(await nameField(), ' 2');
      // The keyboard is on "Publikovat" when the model turns out published: it stays on the button that is left.
      document.querySelector<HTMLElement>('[data-save-button="main"]')!.focus();
      await act(async () => drop());
      await waitFor(() => expect(badge('state.published')).toBe(true));
      await waitFor(() => expect(where()).toBe('/models/m9/edit'));
      expect(await nameField()).toHaveProperty('value', 'Nová koule 2');
      expect(window.dispatchEvent(new Event(LEAVE_GUARD_CHECK_EVENT, { cancelable: true }))).toBe(false);
      expect(notice()).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: t('form.save') }));

      await press(user, 'form.save');
      await done();
      expect(conflict()).toBeNull();
      expect(puts().map((p) => [p.version, p.name])).toEqual([
        [1, 'Nová koule'],
        [3, 'Nová koule 2'],
      ]);
    });

    it.each([
      ['publishing again', 'form.publish'],
      ['saving', 'form.saveDraft'],
    ])('stored, the model cannot be read: the result is not known; %s goes through', async (_, button) => {
      publishAnswers = [storedButLost()];
      const user = await open();
      await rename(user, 'Nová koule');
      const restore = failReads();
      await press(user, 'form.publish');
      await unknownShown();
      expect(screen.getByText(t('form.publishUnknown.text'), { exact: false })).toBeTruthy();
      expect(conflict()).toBeNull();
      expect(await nameField()).toHaveProperty('value', 'Nová koule');
      restore();

      if (button === 'form.saveDraft') await rename(user, 'Koule 2');
      await press(user, button);
      await done();
      expect(conflict()).toBeNull();
      expect(puts().map((p) => p.version)).toEqual(button === 'form.saveDraft' ? [1, 3] : [1]);
    });

    it('still not readable at the next try: nothing is claimed and nothing typed is lost', async () => {
      publishAnswers = [storedButLost()];
      const user = await open();
      await rename(user, 'Nová koule');
      const restore = failReads();
      await press(user, 'form.publish');
      await unknownShown();
      await rename(user, 'Koule 2');
      const reads = () => calls('GET', '/api/models/m9');
      const before = reads();
      await press(user, 'form.saveDraft');
      await waitFor(() => expect(reads()).toBe(before + 1));
      await unknownShown();
      expect(screen.queryByText(t('form.saveFailed'))).toBeNull();
      expect(await nameField()).toHaveProperty('value', 'Koule 2');
      expect(puts()).toHaveLength(1);
      restore();
    });

    it('not published when read, not readable at the next try: the result is not known again', async () => {
      publishAnswers = [network];
      const user = await open();
      await rename(user, 'Nová koule');
      await press(user, 'form.publish');
      await failureShown();
      around((method, path) => (method === 'GET' && path === '/api/models/m9' ? lost() : undefined));
      await press(user, 'form.publish');
      await unknownShown();
      expect(screen.queryByText(t('form.saveFailed'))).toBeNull();
      expect(publishVersions()).toEqual([2]);
    });

    it('an unanswered preview of new files keeps saying that the result is not known', async () => {
      publishAnswers = [network];
      const user = await open();
      await rename(user, 'Nová koule');
      const restore = failReads();
      await press(user, 'form.publish');
      await unknownShown();
      restore();
      around((_, path) => (path === '/api/models/m9/impact' ? lost() : undefined));
      await addImage(user, 'prvni.png');
      await press(user, 'form.saveDraft');
      await waitFor(() => expect(calls('POST', '/api/models/m9/impact')).toBe(1));
      await unknownShown();
      expect(screen.queryByText(t('form.saveFailed'))).toBeNull();
    });

    it('once the model was read, a refused publish leaves it a draft again', async () => {
      publishAnswers = [network, refused()];
      const user = await open();
      await rename(user, 'Nová koule');
      const restore = failReads();
      await press(user, 'form.publish');
      await unknownShown();
      restore();
      await press(user, 'form.publish');
      await failureShown();
      expect(badge('state.draft')).toBe(true);
      expect(badge('state.unknown')).toBe(false);
    });

    it('not stored, the model cannot be read: publishing again publishes it', async () => {
      publishAnswers = [network];
      const user = await open();
      await rename(user, 'Nová koule');
      const restore = failReads();
      await press(user, 'form.publish');
      await unknownShown();
      restore();
      await press(user, 'form.publish');
      await done();
      expect(publishVersions()).toEqual([2, 2]);
    });

    it('stored only after the model was read: the next publish still knows its own', async () => {
      publishAnswers = [network];
      const user = await open();
      await rename(user, 'Nová koule');
      await press(user, 'form.publish');
      await failureShown();
      publishIt();
      await press(user, 'form.publish');
      await done();
      expect(conflict()).toBeNull();
    });

    it.each([
      ['edited the draft', { name: 'Koule od Dany', version: 3 }],
      ['published it and edited it', { name: 'Koule od Dany', state: 'published', version: 4 }],
    ])('someone else %s: the conflict dialog opens at once', async (_, change) => {
      publishAnswers = [
        () => {
          server = { ...server, ...change };
          return network();
        },
      ];
      const user = await open();
      await rename(user, 'Nová koule');
      await press(user, 'form.publish');
      await screen.findByRole('alertdialog', { name: t('conflict.title') });
      await waitFor(() => expect(where()).toBe('/models/m9/edit'));
      expect(server.name).toBe('Koule od Dany');
    });

    it('someone else published their edit while the result was not known: the conflict dialog opens', async () => {
      publishAnswers = [network];
      const user = await open();
      await rename(user, 'Nová koule');
      const restore = failReads();
      await press(user, 'form.publish');
      await unknownShown();
      restore();
      server = { ...server, name: 'Koule od Dany', state: 'published', version: 4 };
      await rename(user, 'Moje koule');
      await press(user, 'form.saveDraft');
      await screen.findByRole('alertdialog', { name: t('conflict.title') });
      expect(server.name).toBe('Koule od Dany');
    });

    it('a new model whose publish could not be checked: its edit page does not call it a draft', async () => {
      publishAnswers = [storedButLost()];
      const user = await fillForm(objWithUv());
      let failed = false;
      around((method, path) => {
        if (failed || method !== 'GET' || path !== '/api/models/m9' || publishVersions().length === 0) return undefined;
        failed = true;
        return lost();
      });
      await user.click(screen.getByRole('button', { name: t('form.publish') }));
      await waitFor(() => expect(where()).toBe('/models/m9/edit'));
      await waitFor(() => expect(badge('state.published')).toBe(true));
      expect(notice()).toBeNull();
    });

    it('a new model: its publish is found stored and the create finishes', async () => {
      publishAnswers = [storedButLost()];
      const user = await fillForm(objWithUv());
      await user.click(screen.getByRole('button', { name: t('form.publish') }));
      await done();
      expect(calls('POST', '/api/models')).toBe(1);
    });
  });

  describe('someone else saves before the publish (#564)', () => {
    const fake = api.getMockImplementation()!;
    afterEach(() => void api.mockImplementation(fake));
    /** Dana saves once, right after this form's `method path` is answered. */
    const danaSavesAfter = (method: string, path: string) => {
      const restore = around((m, p, next) => {
        if (m !== method || p !== path) return undefined;
        restore();
        return next().then((response) => {
          server = { ...server, name: 'Koule od Dany', version: server.version + 1 };
          return response;
        });
      });
    };
    const conflictDialog = () => screen.findByRole('alertdialog', { name: t('conflict.title') });

    it('an existing model: nothing is published and the dialog says the edit was saved', async () => {
      const emit = vi.spyOn(events, 'emit');
      const user = await open();
      danaSavesAfter('PUT', '/api/models/m9');
      await rename(user, 'Nová koule');
      await press(user, 'form.publish');
      const dialog = await conflictDialog();
      expect(dialog.textContent).toContain(t('conflict.savedText', { name: 'Nová koule' }));
      expect(publishVersions()).toEqual([2]);
      expect(server.state).toBe('draft');
      expect(notice()).toBeNull();
      expect(screen.queryByText(t('form.saveFailed'))).toBeNull();
      expect(emit).toHaveBeenCalledWith('content:changed', { kind: 'model', id: 'm9' });
      emit.mockRestore();

      await press(user, 'conflict.reload');
      await waitFor(async () => expect(await nameField()).toHaveProperty('value', 'Koule od Dany'));
      await waitFor(() => expect(where()).toBe('/models/m9/edit'));
    });

    it('an unchanged draft changed by someone else: the dialog does not claim a save', async () => {
      const user = await open();
      server = { ...server, name: 'Koule od Dany', version: 2 };
      await press(user, 'form.publish');
      const dialog = await conflictDialog();
      expect(dialog.textContent).toContain(t('conflict.text', { name: 'Koule' }));
      expect(server.state).toBe('draft');
    });

    it('a new model: nothing is published; it stays on its edit page, which loads the change', async () => {
      window.history.replaceState(null, '', '/models/new');
      const user = await fillForm(objWithUv());
      danaSavesAfter('POST', '/api/models');
      await user.click(screen.getByRole('button', { name: t('form.publish') }));
      const dialog = await conflictDialog();
      expect(dialog.textContent).toContain(t('conflict.savedText', { name: 'Koule' }));
      await waitFor(() => expect(where()).toBe('/models/m9/edit'));
      expect(publishVersions()).toEqual([1]);
      expect(server.state).toBe('draft');

      await press(user, 'conflict.reload');
      await waitFor(async () => expect(await nameField()).toHaveProperty('value', 'Koule od Dany'));
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(notice()).toBeNull();
      expect(calls('POST', '/api/models')).toBe(1);
    });

    it('a new model: the dialog names what was sent, not what was typed since', async () => {
      window.history.replaceState(null, '', '/models/new');
      let refuse!: () => void;
      publishAnswers = [() => new Promise<Response>((resolve) => (refuse = () => resolve(versionConflict())))];
      const user = await fillForm(objWithUv());
      await user.click(screen.getByRole('button', { name: t('form.publish') }));
      await waitFor(() => expect(publishVersions()).toEqual([1]));
      await user.type(await nameField(), ' dopsáno');
      await act(async () => refuse());
      expect((await conflictDialog()).textContent).toContain(t('conflict.savedText', { name: 'Koule' }));
      expect((await conflictDialog()).textContent).not.toContain('dopsáno');
    });

    it('a new model is published at the version its create made, without reading it first', async () => {
      const user = await fillForm(objWithUv());
      await user.click(screen.getByRole('button', { name: t('form.publish') }));
      await done();
      expect(publishVersions()).toEqual([1]);
      // The detail page reads the model afterwards; nothing does between the create and the publish.
      const paths = api.mock.calls.map(
        ([u, i]) => `${i?.method ?? 'GET'} ${new URL(String(u), 'https://app').pathname}`,
      );
      expect(paths.slice(0, paths.indexOf('POST /api/models/m9/publish'))).not.toContain('GET /api/models/m9');
    });
  });
});

describe('a save that ends after the author left the form (#574)', () => {
  const nameField = () => screen.findByRole<HTMLInputElement>('textbox', { name: t('form.name') });
  const press = (user: ReturnType<typeof userEvent.setup>, key: string) =>
    user.click(screen.getByRole('button', { name: t(key) }));
  const where = () => screen.getByTestId('where').textContent;
  const lost = () => Promise.reject(new TypeError('Failed to fetch'));
  const status =
    (code: number, name = 'X') =>
    () =>
      Promise.resolve(json({ type: 'x', title: 'x', status: code, code: name }, code));
  const warning = (title: string, description: string) => [[{ tone: 'warning', title: t(title), description }]];
  const success = (title: string, description: string) => [[{ tone: 'success', title: t(title), description }]];
  const toasts = () => vi.mocked(showToast).mock.calls;
  let real: typeof api extends { getMockImplementation: () => infer F } ? NonNullable<F> : never;
  beforeEach(() => {
    real = api.getMockImplementation()!;
    window.history.replaceState(null, '', '/models/m9/edit');
  });
  afterEach(() => {
    api.mockImplementation(real);
    window.history.replaceState(null, '', '/');
  });

  /** A request that waits: `open()` lets it go on to `then`. */
  const held = () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    return { open, then: (then: () => Promise<Response>) => () => gate.then(then) };
  };
  /** Leaves for the form of a new model, types there, lets the held request go and checks the author stays. */
  const leaveAndFinish = async (user: ReturnType<typeof userEvent.setup>, open: () => void) => {
    await act(async () => void (await goTo('/models/new')));
    await screen.findByRole('heading', { level: 1, name: t('create.title') });
    await user.type(await nameField(), 'Jiný model');
    vi.mocked(showToast).mockClear();
    await act(async () => {
      open();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(where()).toBe('/models/new');
    expect(await nameField()).toHaveProperty('value', 'Jiný model');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  };
  const openStored = async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit', shellQueryClient()));
    await nameField();
    return user;
  };
  const publishes = () => calls('POST', '/api/models/m9/publish');
  /** Renames m9 and publishes it; the publish is held. */
  const publishRenamed = async (then: () => Promise<Response>) => {
    const request = held();
    publishAnswers = [request.then(then)];
    const user = await openStored();
    await user.type(await nameField(), '!');
    await press(user, 'form.publish');
    await waitFor(() => expect(publishes()).toBe(1));
    return { user, open: request.open };
  };
  const storedThenLost = () => {
    server = { ...server, state: 'published', version: server.version + 1 };
    return lost();
  };
  const changedThenLost = () => {
    server = { ...server, version: server.version + 1 };
    return lost();
  };

  it('a save: the message names the model', async () => {
    const request = held();
    api.mockImplementation(async (input, init) => {
      if (init?.method === 'PUT') await request.then(() => Promise.resolve(json({})))();
      return real(input, init);
    });
    const user = await openStored();
    await user.type(await nameField(), '!');
    await press(user, 'form.saveDraft');
    await waitFor(() => expect(calls('PUT', '/api/models/m9')).toBe(1));
    await leaveAndFinish(user, request.open);
    expect(server.name).toBe('Koule!');
    expect(toasts()).toStrictEqual(success('form.saved', 'Koule!'));
  });

  it('with the form open the success message is as before, without the name', async () => {
    const user = await openStored();
    await user.type(await nameField(), '!');
    vi.mocked(showToast).mockClear();
    await press(user, 'form.saveDraft');
    await waitFor(() => expect(where()).toBe('/models/m9'));
    expect(toasts()).toStrictEqual([[{ tone: 'success', title: t('form.saved') }]]);
  });

  it.each([
    ['refused (422)', status(422, 'VALIDATION_FAILED'), 'form.publishFailed.title'],
    ['refused (409)', status(409, 'VERSION_CONFLICT'), 'form.publishConflict.title'],
    ['met by an outage (503)', status(503), 'form.saved'],
    ['timed out (408)', status(408), 'form.saved'],
    ['lost, not stored', lost, 'form.saved'],
    ['lost, someone else saved meanwhile', changedThenLost, 'form.saved'],
  ])('publish of an edited model %s: one warning with the name', async (_, answer, title) => {
    const { user, open } = await publishRenamed(answer);
    await leaveAndFinish(user, open);
    expect(toasts()).toStrictEqual(warning(title, 'Koule!'));
  });

  it('publish stored but its answer lost: the success message names the model', async () => {
    const { user, open } = await publishRenamed(storedThenLost);
    await leaveAndFinish(user, open);
    expect(toasts()).toStrictEqual(success('form.savedPublished', 'Koule!'));
  });

  it('the same after more was typed before leaving: the success message names the model', async () => {
    const { user, open } = await publishRenamed(storedThenLost);
    await user.type(await nameField(), '?');
    await leaveAndFinish(user, open);
    expect(toasts()).toStrictEqual(success('form.savedPublished', 'Koule!'));
  });

  it('publish alone (nothing to save) refused: the warning', async () => {
    const request = held();
    publishAnswers = [request.then(status(422, 'VALIDATION_FAILED'))];
    const user = await openStored();
    await press(user, 'form.publish');
    await waitFor(() => expect(publishes()).toBe(1));
    await leaveAndFinish(user, request.open);
    expect(toasts()).toStrictEqual(warning('form.publishFailed.title', 'Koule'));
  });

  it('the read before the next publish gets no answer: the warning does not claim a failure', async () => {
    const request = held();
    let reads: 'ok' | 'lost' | 'held' = 'ok';
    api.mockImplementation((input, init) => {
      const get = (init?.method ?? 'GET') === 'GET' && String(input).endsWith('/api/models/m9');
      if (!get || reads === 'ok') return real(input, init);
      return reads === 'lost' ? lost() : request.then(lost)();
    });
    publishAnswers = [
      () => {
        reads = 'lost';
        return lost();
      },
    ];
    const user = await openStored();
    await press(user, 'form.publish');
    await screen.findByText(t('form.publishUnknown.title'));
    reads = 'held';
    const before = calls('GET', '/api/models/m9');
    await press(user, 'form.publish');
    await waitFor(() => expect(calls('GET', '/api/models/m9')).toBe(before + 1));
    await leaveAndFinish(user, request.open);
    expect(toasts()).toStrictEqual(warning('form.saved', 'Koule'));
  });

  it('a model found published before the next publish, which then gets no answer: still a warning', async () => {
    const request = held();
    let lose = false;
    api.mockImplementation((input, init) => {
      const get = (init?.method ?? 'GET') === 'GET' && String(input).endsWith('/api/models/m9');
      return get && lose ? lost() : real(input, init);
    });
    publishAnswers = [
      () => {
        lose = true;
        return storedThenLost();
      },
      request.then(() => {
        lose = true;
        return lost();
      }),
    ];
    const user = await openStored();
    await press(user, 'form.publish');
    await screen.findByText(t('form.publishUnknown.title'));
    lose = false;
    await press(user, 'form.publish');
    await waitFor(() => expect(publishes()).toBe(2));
    await leaveAndFinish(user, request.open);
    expect(toasts()).toStrictEqual(warning('form.saved', 'Koule'));
  });

  it.each([
    ['refused', status(422, 'VALIDATION_FAILED'), 'form.publishFailed.title'],
    ['lost', lost, 'form.saved'],
    ['refused (409)', status(409, 'VERSION_CONFLICT'), 'form.publishConflict.title'],
  ])('publish of a new model %s: one warning with the name', async (_, answer, title) => {
    const request = held();
    publishAnswers = [request.then(answer)];
    window.history.replaceState(null, '', '/models/new');
    const user = await fillForm(objWithUv());
    await press(user, 'form.publish');
    await waitFor(() => expect(publishes()).toBe(1));
    await act(async () => void (await goTo('/models')));
    vi.mocked(showToast).mockClear();
    await act(async () => {
      request.open();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(where()).toBe('/models');
    expect(toasts()).toStrictEqual(warning(title, 'Koule'));
  });

  describe('a save that fails (#584)', () => {
    const conflict = status(409, 'VERSION_CONFLICT');
    const outage = status(503);
    const answers: [string, () => Promise<Response>, string][] = [
      ['refused', status(422, 'VALIDATION_FAILED'), 'form.left.notSaved'],
      ['met by someone else’s change', conflict, 'form.left.saveConflict'],
      ['lost and not stored', lost, 'form.left.notSaved'],
      ['met by an outage', outage, 'form.left.notSaved'],
    ];
    /** Holds the next `method path`, which then ends with `answer`. */
    const holding = (method: string, path: string, answer: () => Promise<Response>) => {
      const request = held();
      api.mockImplementation((input, init) =>
        (init?.method ?? 'GET') === method && new URL(String(input), 'https://app').pathname === path
          ? request.then(answer)()
          : real(input, init),
      );
      return request.open;
    };

    it.each(answers)('an edit %s: a warning names the model', async (_, answer, title) => {
      const open = holding('PUT', '/api/models/m9', answer);
      const user = await openStored();
      await user.type(await nameField(), '!');
      await press(user, 'form.saveDraft');
      await waitFor(() => expect(calls('PUT', '/api/models/m9')).toBe(1));
      await leaveAndFinish(user, open);
      expect(toasts()).toStrictEqual(warning(title, 'Koule!'));
    });

    /** Fills the form of a new model, presses `key` and leaves for the listing before `open()`. */
    const createAndLeave = async (open: () => void, sent: () => void, beforeSaving?: () => void) => {
      window.history.replaceState(null, '', '/models/new');
      const user = await fillForm(objWithUv());
      beforeSaving?.();
      await press(user, 'form.saveDraft');
      await waitFor(sent);
      await act(async () => void (await goTo('/models')));
      vi.mocked(showToast).mockClear();
      await act(async () => {
        open();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(where()).toBe('/models');
    };

    it.each(answers.filter(([what]) => !what.includes('change')))(
      'a create %s: a warning names the model',
      async (_, answer, edited) => {
        // A create is not read back: without an answer nothing is known about it.
        const title = answer === lost || answer === outage ? 'form.left.saveUnknown' : edited;
        const open = holding('POST', '/api/models', answer);
        await createAndLeave(open, () => expect(calls('POST', '/api/models')).toBe(1));
        expect(toasts()).toStrictEqual(warning(title, 'Koule'));
      },
    );

    type Outcome = 'failed' | 'superseded' | 'broken';
    /** The accepted processing ends like this once `open()` is called. */
    const processing = (outcome: Outcome) => {
      const request = held();
      vi.mocked(followOperation).mockImplementationOnce(async (id) => {
        await request.then(async () => new Response())();
        if (outcome === 'broken') throw new TypeError('Failed to fetch');
        if (outcome === 'superseded') return { reason: 'superseded', operation: undefined };
        return { reason: 'finished', operation: { id, kind: 'model-processing', state: 'failed', created: 'x' } };
      });
      return request.open;
    };

    it('a create already done, not named: not known (#1050)', async () => {
      const open = holding('POST', '/api/models', status(409, 'REQUEST_ALREADY_DONE'));
      await createAndLeave(open, () => expect(calls('POST', '/api/models')).toBe(1));
      expect(toasts()).toStrictEqual(warning('form.left.saveUnknown', 'Koule'));
    });

    it('an edit without an answer, then signed out: not known (#1050)', async () => {
      const open = holding('PUT', '/api/models/m9', () => {
        api.mockImplementation(status(401, 'UNAUTHENTICATED'));
        return lost();
      });
      const user = await openStored();
      await user.type(await nameField(), '!');
      await press(user, 'form.saveDraft');
      await waitFor(() => expect(calls('PUT', '/api/models/m9')).toBe(1));
      await leaveAndFinish(user, open);
      // The author closes the dialog of the ended sign-in: the waiting read gets its 401.
      await act(async () => {
        getAuthClient().dismissReauthentication();
        await new Promise((resolve) => setTimeout(resolve, 100));
      });
      await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
      expect(toasts()).toStrictEqual(warning('form.left.saveUnknown', 'Koule!'));
    });

    it('an earlier lost edit that cannot be read before the next one: not known (#1050)', async () => {
      api.mockImplementation((input, init) => {
        const path = new URL(String(input), 'https://app').pathname;
        const method = init?.method ?? 'GET';
        if (path === '/api/models/m9' && method === 'PUT') return lost();
        return path === '/api/models/m9' && calls('PUT', path) > 0 ? outage() : real(input, init);
      });
      const user = await openStored();
      await user.type(await nameField(), '!');
      await press(user, 'form.saveDraft');
      await screen.findByText(t('form.left.saveUnknown'));
      const open = holding('GET', '/api/models/m9', outage);
      await press(user, 'form.saveDraft');
      await leaveAndFinish(user, open);
      expect(toasts()).toStrictEqual(warning('form.left.saveUnknown', 'Koule!'));
      expect(calls('PUT', '/api/models/m9')).toBe(1);
    });

    const addImage = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, png('prvni.png'));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: t('form.saveDraft') })).toHaveProperty('disabled', false),
      );
    };
    /** The author closes the dialog of the ended sign-in, so the waiting request gets its 401; then signs in again. */
    const giveUpSigningIn = async () => {
      await act(async () => {
        getAuthClient().dismissReauthentication();
        await new Promise((resolve) => setTimeout(resolve, 100));
      });
      await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
    };
    const signedOut = () => {
      const answer = status(401, 'UNAUTHENTICATED');
      api.mockImplementation(answer);
      return answer();
    };

    it('an edit answered by the ended sign-in: not saved (#1050)', async () => {
      const open = holding('PUT', '/api/models/m9', signedOut);
      const user = await openStored();
      await user.type(await nameField(), '!');
      await press(user, 'form.saveDraft');
      await waitFor(() => expect(calls('PUT', '/api/models/m9')).toBe(1));
      await leaveAndFinish(user, open);
      await giveUpSigningIn();
      expect(toasts()).toStrictEqual(warning('form.left.notSaved', 'Koule!'));
    });

    it('a repeated create answered by the ended sign-in: not known (#1050)', async () => {
      window.history.replaceState(null, '', '/models/new');
      lostCreates = 1;
      const user = await fillForm(objWithUv());
      await press(user, 'form.saveDraft');
      await screen.findByText(t('form.saveFailed'));
      const open = holding('POST', '/api/models', signedOut);
      await press(user, 'form.saveDraft');
      await waitFor(() => expect(calls('POST', '/api/models')).toBe(2));
      await act(async () => void (await goTo('/models')));
      vi.mocked(showToast).mockClear();
      await act(async () => open());
      await giveUpSigningIn();
      expect(toasts()).toStrictEqual(warning('form.left.saveUnknown', 'Koule'));
    });

    /** A PUT and every read after it are lost, until `after` answers the reads. */
    const loseEdit = () => {
      const state: { read: () => Promise<Response>; put: boolean } = { read: lost, put: true };
      api.mockImplementation((input, init) => {
        const path = new URL(String(input), 'https://app').pathname;
        const method = init?.method ?? 'GET';
        if (path === '/api/models/m9' && method === 'PUT' && state.put) return lost();
        const read = path === '/api/models/m9' && method === 'GET' && calls('PUT', path) > 0;
        return read ? state.read() : real(input, init);
      });
      return state;
    };

    it('an earlier lost edit, the read before the next one refused: not saved (#1050)', async () => {
      const server = loseEdit();
      const user = await openStored();
      await user.type(await nameField(), '!');
      await press(user, 'form.saveDraft');
      await screen.findByText(t('form.left.saveUnknown'));
      const request = held();
      server.read = request.then(status(403, 'NOT_PERMITTED'));
      await press(user, 'form.saveDraft');
      await leaveAndFinish(user, request.open);
      expect(toasts()).toStrictEqual(warning('form.left.notSaved', 'Koule!'));
    });

    it('an earlier lost edit whose files are still processed: not known (#1050)', async () => {
      const server = loseEdit();
      const user = await openStored();
      await addImage(user);
      await press(user, 'form.saveDraft');
      await screen.findByText(t('form.left.saveUnknown'));
      const request = held();
      server.read = request.then(async () => json({ ...model, version: 2, processingState: 'processing' }));
      await press(user, 'form.saveDraft');
      await leaveAndFinish(user, request.open);
      expect(toasts()).toStrictEqual(warning('form.left.saveUnknown', 'Koule'));
    });

    it('a lost edit and a lost publish, then a read that gets no answer: not known (#1050)', async () => {
      const server = loseEdit();
      const user = await openStored();
      await user.type(await nameField(), '!');
      await press(user, 'form.saveDraft');
      await screen.findByText(t('form.left.saveUnknown'));
      server.read = () => Promise.resolve(json(model));
      await user.type(await nameField(), '{Backspace}');
      publishAnswers = [
        () => {
          server.read = lost;
          return lost();
        },
      ];
      await press(user, 'form.publish');
      await screen.findByText(t('form.publishUnknown.title'));
      const request = held();
      server.read = request.then(lost);
      await user.type(await nameField(), '?');
      await press(user, 'form.saveDraft');
      await leaveAndFinish(user, request.open);
      expect(toasts()).toStrictEqual(warning('form.left.saveUnknown', 'Koule?'));
    });

    it.each<[Outcome, string]>([
      ['failed', 'form.left.filesFailed'],
      ['superseded', 'form.left.filesUnknown'],
      ['broken', 'form.left.filesUnknown'],
    ])('an accepted edit whose processing is %s: the warning says what is saved', async (outcome, title) => {
      api.mockImplementation(async (input, init) => {
        if (init?.method !== 'PUT') return real(input, init);
        return json({ id: 'proc', kind: 'model-processing', state: 'queued', created: 'x' }, 202);
      });
      const open = processing(outcome);
      const user = await openStored();
      await user.type(await nameField(), '!');
      await press(user, 'form.saveDraft');
      await waitFor(() => expect(followOperation).toHaveBeenLastCalledWith('proc', expect.anything()));
      await leaveAndFinish(user, open);
      expect(toasts()).toStrictEqual(warning(title, 'Koule!'));
    });

    it.each<[Outcome, string]>([
      ['failed', 'form.left.notSaved'],
      ['superseded', 'form.left.saveUnknown'],
      ['broken', 'form.left.saveUnknown'],
    ])('a create whose processing is %s: the warning says what is known', async (outcome, title) => {
      processingState = 'queued';
      let open!: () => void;
      await createAndLeave(
        () => open(),
        () => expect(calls('POST', '/api/models')).toBe(1),
        // After the file's own check, which is followed the same way.
        () => (open = processing(outcome)),
      );
      expect(toasts()).toStrictEqual(warning(title, 'Koule'));
    });

    const impact = () =>
      Promise.resolve(
        json({
          quizzes: [],
          chapters: [],
          relinked: [],
          removed: [{ textureId: 'tx1', areaId: 'a1', name: 'Hlavice' }],
          added: [],
        }),
      );

    it.each<[string, () => Promise<Response>]>([
      ['gets no answer', lost],
      ['finds something to ask about', impact],
    ])('the preview of new files %s: nothing is sent, and the warning says so', async (_, answer) => {
      const open = holding('POST', '/api/models/m9/impact', answer);
      const user = await openStored();
      await addImage(user);
      await press(user, 'form.saveDraft');
      await waitFor(() => expect(calls('POST', '/api/models/m9/impact')).toBe(1));
      await leaveAndFinish(user, open);
      expect(calls('PUT', '/api/models/m9')).toBe(0);
      expect(toasts()).toStrictEqual(warning('form.left.notSaved', 'Koule'));
    });

    it('the preview of new files after a lost edit gets no answer: not known (#1050)', async () => {
      api.mockImplementation((input, init) => {
        const path = new URL(String(input), 'https://app').pathname;
        const method = init?.method ?? 'GET';
        if (path === '/api/models/m9' && method === 'PUT') return lost();
        return path === '/api/models/m9' && calls('PUT', path) > 0 ? lost() : real(input, init);
      });
      const user = await openStored();
      await user.type(await nameField(), '!');
      await press(user, 'form.saveDraft');
      await screen.findByText(t('form.left.saveUnknown'));
      const open = holding('POST', '/api/models/m9/impact', lost);
      await addImage(user);
      await press(user, 'form.saveDraft');
      await waitFor(() => expect(calls('POST', '/api/models/m9/impact')).toBe(1));
      await leaveAndFinish(user, open);
      expect(toasts()).toStrictEqual(warning('form.left.saveUnknown', 'Koule!'));
    });

    it('the read before a save after a lost publish gets no answer: the edit is not saved', async () => {
      const request = held();
      let reads: 'lost' | 'held' | 'ok' = 'ok';
      api.mockImplementation((input, init) => {
        const read =
          (init?.method ?? 'GET') === 'GET' && new URL(String(input), 'https://app').pathname === '/api/models/m9';
        if (read && reads === 'lost') return lost();
        if (read && reads === 'held') return request.then(lost)();
        return real(input, init);
      });
      publishAnswers = [
        () => {
          reads = 'lost';
          return lost();
        },
      ];
      const user = await openStored();
      await press(user, 'form.publish');
      await screen.findByText(t('form.publishUnknown.title'));
      reads = 'held';
      await user.type(await nameField(), '!');
      await press(user, 'form.saveDraft');
      await leaveAndFinish(user, request.open);
      expect(calls('PUT', '/api/models/m9')).toBe(0);
      expect(toasts()).toStrictEqual(warning('form.left.notSaved', 'Koule!'));
    });
  });
});

describe('a save over the rate limit (429 of the gateway, no problem body)', () => {
  const limited = () => new Response('<html>429 Too Many Requests</html>', { status: 429 });

  it('creating: says the server is busy and keeps the input', async () => {
    const user = await fillForm(objWithUv());
    api.mockImplementationOnce(async () => limited());
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    expect(await screen.findByText(i18n.t('common:serverBusy'))).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: t('form.name') }).value).toBe('Koule');
  });

  it('updating: says the server is busy and keeps the input', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    const name = await screen.findByRole<HTMLInputElement>('textbox', { name: t('form.name') });
    await user.clear(name);
    await user.type(name, 'Koule 2');
    api.mockImplementationOnce(async () => limited());
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    expect(await screen.findByText(i18n.t('common:serverBusy'))).toBeTruthy();
    expect(name.value).toBe('Koule 2');
  });
});

describe('text typed while a save runs, and a save without an answer (#590, #565, #583)', () => {
  const fake = api.getMockImplementation()!;
  let gate: Promise<void> | undefined;
  /** How the next edit ends: stored or not before its answer is lost; `changed` = someone else wrote over it. */
  let lose: 'stored' | 'not stored' | 'changed' | 'failed' | undefined;
  let readFails = false;
  beforeEach(() => {
    gate = lose = undefined;
    readFails = false;
    window.history.replaceState(null, '', '/');
    vi.mocked(showToast).mockClear();
    api.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'https://app').pathname;
      const method = init?.method ?? 'GET';
      if (method === 'GET' && readFails && path === '/api/models/m9' && lose === undefined && puts().length > 0)
        throw new TypeError('Failed to fetch');
      const writes = method === 'PUT' || (method === 'POST' && path === '/api/models');
      if (!writes) return fake(input, init);
      await gate;
      const how = lose;
      lose = undefined;
      if (how === 'failed')
        return new Response(JSON.stringify({ type: 'x', title: 'x', status: 500, code: 'INTERNAL_ERROR' }), {
          status: 500,
          headers: { 'Content-Type': 'application/problem+json' },
        });
      const response = how === 'not stored' ? undefined : await fake(input, init);
      if (how === 'changed') server = { ...server, name: 'Cizí' };
      if (how) throw new TypeError('Failed to fetch');
      return response!;
    });
  });
  afterEach(() => void api.mockImplementation(fake));

  const puts = () =>
    api.mock.calls
      .filter(([, init]) => init?.method === 'PUT')
      .map(([, init]) => JSON.parse(String(init?.body)) as { name: string; version: number });
  const nameField = () => screen.getByRole<HTMLInputElement>('textbox', { name: t('form.name') });
  const press = (user: ReturnType<typeof userEvent.setup>, key: string) =>
    user.click(screen.getByRole('button', { name: t(key) }));
  const where = () => screen.getByTestId('where').textContent;
  const titles = () => vi.mocked(showToast).mock.calls.map(([toast]) => toast.title);
  const open = async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    return user;
  };
  const hold = () => {
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    return () =>
      act(async () => {
        gate = undefined;
        release();
      });
  };

  it('typed during an edit: the form stays, the next save goes over version 2', async () => {
    const user = await open();
    await user.type(nameField(), ' jedna');
    const answer = hold();
    await press(user, 'form.saveDraft');
    await user.type(nameField(), ' dvě');
    await answer();
    await waitFor(() => expect(titles()).toEqual([t('form.savedEarlier')]));
    await waitFor(() => expect(where()).toBe('/models/m9/edit'));
    expect(nameField().value).toBe('Koule jedna dvě');
    await press(user, 'form.saveDraft');
    await waitFor(() => expect(where()).toBe('/models/m9'));
    expect(puts().map((p) => p.version)).toEqual([1, 2]);
    expect(server.name).toBe('Koule jedna dvě');
  });

  it.each(['form.saveDraft', 'form.publish'])(
    'typed during the create ("%s"): the address is the edit page, the text stays and saves over the new model',
    async (button) => {
      const user = await fillForm(objWithUv());
      const answer = hold();
      await press(user, button);
      await user.type(nameField(), ' dál');
      await answer();
      const title = button === 'form.publish' ? 'form.publishedEarlier' : 'form.savedEarlier';
      await waitFor(() => expect(titles()).toEqual([t(title)]));
      expect(screen.getByTestId('where').textContent).toBe('/models/m9/edit');
      expect(nameField().value).toBe('Koule dál');
      // The fake's publish changes nothing: what it holds is version 1 of the new model.
      server = { ...server, state: button === 'form.publish' ? 'published' : 'draft' };
      const version = server.version;
      await press(user, button === 'form.publish' ? 'form.save' : 'form.saveDraft');
      await waitFor(() => expect(puts()).toHaveLength(1));
      expect(puts()[0]).toMatchObject({ name: 'Koule dál', version });
    },
  );

  it.each([
    { what: 'refused', status: 422, code: 'VALIDATION_FAILED', notice: 'form.publishFailed.title' },
    { what: 'met by a change', status: 409, code: 'VERSION_CONFLICT', notice: 'conflict.title' },
  ])('#565: typed during a create whose publish is $what: the text stays', async ({ status, code, notice }) => {
    publishAnswers = [json({ type: 'x', title: 'x', status, code }, status)];
    const user = await fillForm(objWithUv());
    const answer = hold();
    await press(user, 'form.publish');
    await user.type(nameField(), ' dál');
    await answer();
    expect(await screen.findByText(t(notice))).toBeTruthy();
    if (code === 'VERSION_CONFLICT') await user.keyboard('{Escape}');
    expect(screen.getByTestId('where').textContent).toBe('/models/m9/edit');
    expect(nameField().value).toBe('Koule dál');
    await press(user, 'form.saveDraft');
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]).toMatchObject({ name: 'Koule dál', version: 1 });
  });

  async function loseSave(how: typeof lose) {
    const user = await open();
    await user.type(nameField(), ' moje');
    lose = how;
    await press(user, 'form.saveDraft');
    return user;
  }

  it.each([
    { what: 'not stored', how: 'not stored' as const, fails: false },
    { what: 'with an unknown result', how: 'stored' as const, fails: true },
  ])('#638: after a save $what the focus is back on the pressed button', async ({ how, fails }) => {
    const user = await open();
    await user.type(nameField(), ' moje');
    lose = how;
    readFails = fails;
    const answer = hold();
    const save = screen.getByRole('button', { name: t('form.saveDraft') });
    await user.click(save);
    await waitFor(() => expect(puts()).toHaveLength(1));
    // A browser moves the focus of a disabled button to <body>; jsdom does not.
    (document.activeElement as HTMLElement).blur();
    await answer();
    await waitFor(() => expect(document.activeElement).toBe(save));
  });

  it('#657: a publish refused because the model is no longer the author’s says only that', async () => {
    publishAnswers = [json({ type: 'x', title: 'x', status: 403, code: 'NOT_PERMITTED' }, 403)];
    const user = await open();
    await press(user, 'form.publish');
    expect(await screen.findByText(t('form.forbidden.title'))).toBeTruthy();
    expect(screen.getByText(i18n.t('errors:NOT_PERMITTED'))).toBeTruthy();
    expect(screen.queryByText(t('form.publishFailed.title'))).toBeNull();
    expect(screen.queryByText(t('form.publishFailed.text'), { exact: false })).toBeNull();
    expect(screen.queryByText(t('form.forbidden.saved'))).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('#638: a conflict with nothing changed in the form says nothing about throwing changes away', async () => {
    publishAnswers = [json({ type: 'x', title: 'x', status: 409, code: 'VERSION_CONFLICT' }, 409)];
    const user = await open();
    await press(user, 'form.publish');
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    expect(within(dialog).queryByText(t('conflict.lostText'))).toBeNull();
  });

  it('#638: a publish refused after the edit was stored says the edit is stored', async () => {
    publishAnswers = [json({ type: 'x', title: 'x', status: 403, code: 'NOT_PERMITTED' }, 403)];
    const user = await open();
    await user.type(nameField(), ' moje');
    await press(user, 'form.publish');
    expect(await screen.findByText(t('form.forbidden.title'))).toBeTruthy();
    expect(screen.getByText(t('form.forbidden.saved'))).toBeTruthy();
    expect(server.name).toBe('Koule moje');
  });

  it.each(['Escape', 'conflict.back', 'common.close'])(
    '#638: the conflict dialog says the changes are thrown away; closed with %s it gives the focus back',
    async (how) => {
      const user = await open();
      await user.type(nameField(), ' moje');
      server = { ...server, version: 9 };
      // The disabled button loses the focus in a browser: the dialog has nothing to give it back to. Blurred while
      // the save is held, as jsdom keeps the focus there.
      const answer = hold();
      await press(user, 'form.saveDraft');
      (document.activeElement as HTMLElement).blur();
      await answer();
      const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
      expect(within(dialog).getByText(t('conflict.lostText'))).toBeTruthy();
      if (how === 'Escape') await user.keyboard('{Escape}');
      else await user.click(within(dialog).getByRole('button', { name: t(how) }));
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByRole('button', { name: t('form.saveDraft') })),
      );
    },
  );

  it('an edit without an answer that was stored is done', async () => {
    await loseSave('stored');
    await waitFor(() => expect(where()).toBe('/models/m9'));
    expect(titles()).toEqual([t('form.saved')]);
  });

  it('an edit without an answer that was not stored says so', async () => {
    const user = await loseSave('not stored');
    expect(await screen.findByText(t('form.notSaved.text'))).toBeTruthy();
    await press(user, 'form.saveDraft');
    await waitFor(() => expect(where()).toBe('/models/m9'));
    expect(puts().map((p) => p.version)).toEqual([1, 1]);
  });

  it('a 500 on saving says the fault is ours and that it is not known whether it was saved (#723)', async () => {
    await loseSave('failed');
    expect(await screen.findByText(i18n.t('common:saveServerFault'))).toBeTruthy();
    expect(screen.queryByText(t('form.notSaved.text'))).toBeNull();
  });

  it('an edit without an answer over which the model holds something else is a conflict', async () => {
    await loseSave('changed');
    expect(await screen.findByRole('alertdialog', { name: t('conflict.title') })).toBeTruthy();
  });

  it.each(['stored', 'not stored'] as const)('not known (%s): the next save reads first', async (how) => {
    readFails = true;
    const user = await loseSave(how);
    expect(await screen.findByText(t('form.saveUnknown.text'))).toBeTruthy();
    expect(screen.getByText(t('form.left.saveUnknown'))).toBeTruthy();
    readFails = false;
    await press(user, 'form.saveDraft');
    await waitFor(() => expect(where()).toBe('/models/m9'));
    expect(puts().map((p) => p.version)).toEqual([1, how === 'stored' ? 2 : 1]);
  });
});

describe('a new model under the shell’s router', () => {
  const fake = api.getMockImplementation()!;
  let gate: Promise<void> | undefined;
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    api.mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'https://app');
      if (init?.method === 'POST' && url.pathname === '/api/models') await gate;
      if (url.pathname === '/api/models/m8') return json({ ...server, id: 'm8', name: 'Jiný' });
      return fake(input, init);
    });
  });
  afterEach(() => void api.mockImplementation(fake));

  const nameField = () => screen.getByRole<HTMLInputElement>('textbox', { name: t('form.name') });
  const where = () => screen.getByTestId('where').textContent;
  const to = (path: string) => act(async () => void (await goTo(path)));
  const back = (steps: number) =>
    act(async () => {
      await goTo(steps);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  async function openCreate() {
    const user = userEvent.setup();
    render(browserRemote(i18n, '/models/new'));
    await screen.findByRole('textbox', { name: t('form.name') });
    return user;
  }
  async function createAndStay() {
    const user = await openCreate();
    await user.type(nameField(), 'Koule');
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, objWithUv());
    await screen.findByText(t('file.status.clean'));
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    const input = nameField();
    await user.type(input, ' dál');
    await act(async () => {
      gate = undefined;
      release();
    });
    await waitFor(() => expect(where()).toBe('/models/m9/edit'));
    // The shell leaves the focus and the scroll of the form that goes on alone.
    expect(window.history.state.usr).toMatchObject(SAME_PAGE_STATE);
    return input;
  }

  it('a fragment link before the first save keeps the form', async () => {
    const user = await openCreate();
    const input = nameField();
    await user.type(input, 'Koule');
    await followFragment();
    expect(nameField()).toBe(input);
    expect(input.value).toBe('Koule');
  });

  it('a create that stayed is on its edit page, the same form; a fragment link keeps it', async () => {
    const input = await createAndStay();
    expect(nameField()).toBe(input);
    await followFragment();
    expect(nameField()).toBe(input);
    expect(input.value).toBe('Koule dál');
  });

  it('after it: "new" is empty, back reads the model, forward is empty again, a reload reads it', async () => {
    await createAndStay();
    await to('/models/new');
    await waitFor(() => expect(nameField().value).toBe(''));
    await back(-1);
    await waitFor(() => expect(where()).toBe('/models/m9/edit'));
    await waitFor(() => expect(nameField().value).toBe('Koule'));
    await back(1);
    await waitFor(() => expect(nameField().value).toBe(''));
    cleanup();
    render(browserRemote(i18n, '/models/m9/edit'));
    await waitFor(() => expect(nameField().value).toBe('Koule'));
  });

  it('after it, another model’s edit page shows that model', async () => {
    await createAndStay();
    await to('/models/m8/edit');
    await waitFor(() => expect(nameField().value).toBe('Jiný'));
  });
});

describe('what is said and compared after a model save (#590, #583)', () => {
  const fake = api.getMockImplementation()!;
  let gate: Promise<void> | undefined;
  beforeEach(() => {
    gate = undefined;
    window.history.replaceState(null, '', '/');
    vi.mocked(showToast).mockClear();
    api.mockImplementation(async (input, init) => {
      if (init?.method === 'PUT') await gate;
      return fake(input, init);
    });
  });
  afterEach(async () => {
    api.mockImplementation(fake);
    await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  });

  const nameField = () => screen.getByRole<HTMLInputElement>('textbox', { name: t('form.name') });
  const press = (user: ReturnType<typeof userEvent.setup>, key: string) =>
    user.click(screen.getByRole('button', { name: t(key) }));
  const titles = () => vi.mocked(showToast).mock.calls.map(([toast]) => toast.title);
  const open = async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    return user;
  };
  const hold = () => {
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    return () =>
      act(async () => {
        gate = undefined;
        release();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
  };
  const addImage = (user: ReturnType<typeof userEvent.setup>, name: string) =>
    user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, png(name));

  it('"Načíst aktuální verzi" that fails says so; the text and the leave guard stay (#590)', async () => {
    const user = userEvent.setup();
    // The shell's retries, without their delays.
    render(remote(i18n, '/models/m9/edit', shellQueryClient()));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.type(nameField(), ' jedna');
    api.mockImplementation(async (input, init) => {
      if (init?.method === 'PUT') return versionConflict();
      return fake(input, init);
    });
    await press(user, 'form.saveDraft');
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    api.mockImplementation(async () => json({ type: 'x', title: 'x', status: 500, code: 'INTERNAL_ERROR' }, 500));
    await user.click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
    expect(await screen.findByText(t('detail.error'))).toBeTruthy();
    expect(nameField().value).toBe('Koule jedna');
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    // Read again: the form starts from what the server holds.
    api.mockImplementation(fake);
    server = { ...server, name: 'Od Dany', version: 7 };
    await press(user, 'common.retry');
    await waitFor(() => expect(nameField().value).toBe('Od Dany'));
    expect(screen.queryByText(t('detail.error'))).toBeNull();
  });

  it('#716: offline, neither a save nor a load blames the server', async () => {
    const user = userEvent.setup();
    const fake = api.getMockImplementation()!;
    const view = render(remote(i18n, '/models/m9/edit', shellQueryClient()));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.type(nameField(), ' jedna');
    const offline = () => Promise.reject(new TypeError('Failed to fetch'));
    api.mockImplementation(offline);
    await press(user, 'form.saveDraft');
    const noConnection = i18n.t('common:noConnection');
    const server500 = i18n.t('common:problem.INTERNAL_ERROR');
    // The end of this save is not known: its own text stays.
    expect(await screen.findByText(t('form.saveUnknown.text'))).toBeTruthy();
    expect(document.body.textContent).not.toContain(server500);
    view.unmount();
    render(remote(i18n, '/models/m9/edit', shellQueryClient()));
    expect(await screen.findByText(t('detail.error'))).toBeTruthy();
    expect(document.body.textContent).toContain(noConnection);
    expect(document.body.textContent).not.toContain(server500);
    api.mockImplementation(fake);
  });

  /** Opens the form, meets a conflict and asks for the current version, which answers with `reload`. */
  async function reloadAfterConflict(reload: () => Promise<Response> | Response) {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit', shellQueryClient()));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.type(nameField(), ' jedna');
    api.mockImplementation(async (input, init) => (init?.method === 'PUT' ? versionConflict() : fake(input, init)));
    await press(user, 'form.saveDraft');
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    api.mockImplementation(async (input, init) => (init?.method === 'PUT' ? fake(input, init) : reload()));
    await user.click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
    return user;
  }
  const unreadable = () => json({ type: 'x', title: 'x', status: 500, code: 'INTERNAL_ERROR' }, 500);

  it('#638: while "Zkusit znovu" reads, the notice and the focused button stay; a later save drops them', async () => {
    let release: (() => void) | undefined;
    let held = false;
    const user = await reloadAfterConflict(() =>
      held && !release ? new Promise<Response>((resolve) => (release = () => resolve(unreadable()))) : unreadable(),
    );
    const notice = await screen.findByText(t('detail.error'));
    await waitFor(() => expect(document.activeElement?.contains(notice)).toBe(true));
    held = true;
    const retry = screen.getByRole('button', { name: t('common.retry') });
    await user.click(retry);
    await waitFor(() => expect(release).toBeDefined());
    expect(screen.getByText(t('detail.error'))).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: t('detail.loading') })).toBeTruthy();
    expect(document.activeElement).toBe(retry);
    await act(async () => release!());
    // The read is over with its retry: one that succeeded later would start the form anew.
    await waitFor(() => expect(screen.queryByRole('progressbar', { name: t('detail.loading') })).toBeNull(), {
      timeout: 5000,
    });
    // A save that is refused keeps the form: what was said about reading goes all the same.
    api.mockImplementation(async (input, init) =>
      init?.method === 'PUT'
        ? json({ type: 'x', title: 'x', status: 422, code: 'VALIDATION_FAILED' }, 422)
        : fake(input, init),
    );
    await press(user, 'form.saveDraft');
    expect(await screen.findByText(t('form.saveFailed'))).toBeTruthy();
    expect(screen.queryByText(t('detail.error'))).toBeNull();
    api.mockImplementation(fake);
  });

  it('#638: a loaded current version says so and takes the focus', async () => {
    await reloadAfterConflict(() => {
      server = { ...server, name: 'Od Dany', version: 7 };
      return json(server);
    });
    await waitFor(() => expect(nameField().value).toBe('Od Dany'));
    const notice = screen.getByText(t('form.reloaded.title'));
    await waitFor(() => expect(document.activeElement?.contains(notice)).toBe(true));
    api.mockImplementation(async (input, init) =>
      init?.method === 'PUT'
        ? json({ type: 'x', title: 'x', status: 422, code: 'VALIDATION_FAILED' }, 422)
        : fake(input, init),
    );
    const user = userEvent.setup();
    await user.type(nameField(), ' dál');
    await press(user, 'form.saveDraft');
    expect(await screen.findByText(t('form.saveFailed'))).toBeTruthy();
    expect(screen.queryByText(t('form.reloaded.title'))).toBeNull();
    api.mockImplementation(fake);
  });

  it('typed during a publish: the message says it is published and the later changes are not saved', async () => {
    const user = await open();
    await user.type(nameField(), ' jedna');
    const answer = hold();
    await press(user, 'form.publish');
    await user.type(nameField(), ' dvě');
    await answer();
    await waitFor(() => expect(titles()).toEqual([t('form.publishedEarlier')]));
  });

  it('a file added during a save counts as a later change', async () => {
    const user = await open();
    await user.type(nameField(), ' jedna');
    const answer = hold();
    await press(user, 'form.saveDraft');
    await addImage(user, 'kuze.png');
    await answer();
    await waitFor(() => expect(titles()).toEqual([t('form.savedEarlier')]));
    expect(screen.getByTestId('where').textContent).toBe('/models/m9/edit');
  });

  it('the main texture chosen during a save counts as a later change', async () => {
    const user = await open();
    await addImage(user, 'kuze.png');
    await addImage(user, 'sval.png');
    await waitFor(() => expect(screen.getAllByRole('radio', { checked: false }).length).toBeGreaterThan(0));
    const answer = hold();
    await press(user, 'form.saveDraft');
    const other = screen
      .getAllByRole('radio', { checked: false })
      .find((radio) => radio.closest('li')?.textContent?.includes('sval.png'))!;
    await user.click(other);
    await answer();
    await waitFor(() => expect(titles()).toEqual([t('form.savedEarlier')]));
  });

  it('a lost save whose processing failed is not a conflict: the files are compared without their sizes', async () => {
    const user = await open();
    await addImage(user, 'kuze.png');
    await user.type(nameField(), ' jedna');
    const answer = hold();
    await press(user, 'form.saveDraft');
    await user.type(nameField(), ' dvě');
    await answer();
    await waitFor(() => expect(titles()).toEqual([t('form.savedEarlier')]));
    const sized = (node: object): object => ({
      ...node,
      size: 7,
      relatedFiles: ((node as { relatedFiles?: object[] }).relatedFiles ?? []).map(sized),
    });
    server = { ...server, model: sized(server.model) as typeof server.model };
    api.mockImplementation(async (input, init) => {
      if (init?.method !== 'PUT') return fake(input, init);
      const { name, version } = JSON.parse(String(init.body)) as { name: string; version: number };
      server = { ...server, name, version: version + 1 };
      throw new TypeError('Failed to fetch');
    });
    await addImage(user, 'sval.png');
    await press(user, 'form.saveDraft');
    expect(await screen.findByText(t('form.left.filesFailed'))).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('#715: leaving the model form while its save is on its way', () => {
  it('asks in words of the save, also for a reload', async () => {
    const real = api.getMockImplementation()!;
    api.mockImplementation((input, init) =>
      init?.method === 'PUT' ? new Promise<Response>(() => undefined) : real(input, init),
    );
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    await user.type(await screen.findByRole('textbox', { name: t('form.name') }), '!');
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(calls('PUT', '/api/models/m9')).toBe(1));
    // #764: the pressed button is not disabled, so the browser leaves the keyboard on it.
    const pressed = document.querySelector('[data-save-button="draft"]')!;
    expect(pressed.hasAttribute('disabled')).toBe(false);
    expect(pressed.getAttribute('aria-disabled')).toBe('true');
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
    await user.click(screen.getByRole('link', { name: 'Informace' }));
    expect(await screen.findByRole('alertdialog', { name: i18n.t('common:save.leave.title') })).toBeTruthy();
    api.mockImplementation(real);
  });

  it('a save that fails under the question about leaving: after "Zůstat" the keyboard is on the save button', async () => {
    const real = api.getMockImplementation()!;
    let reject!: (error: Error) => void;
    api.mockImplementation((input, init) =>
      init?.method === 'PUT' ? new Promise<Response>((_, refuse) => (reject = refuse)) : real(input, init),
    );
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    await user.type(await screen.findByRole('textbox', { name: t('form.name') }), '!');
    const save = () => screen.getByRole('button', { name: t('form.saveDraft') });
    await user.click(save());
    await waitFor(() => expect(calls('PUT', '/api/models/m9')).toBeGreaterThan(0));
    // As a browser, which takes the focus from a disabled button (jsdom leaves it); then a way out as Back.
    (document.activeElement as HTMLElement).blur();
    const link = Object.assign(document.createElement('a'), { href: '/info' });
    document.body.append(link);
    fireEvent.click(link);
    link.remove();
    await screen.findByRole('alertdialog', { name: i18n.t('common:save.leave.title') });
    api.mockImplementation(real);
    await act(async () => reject(new TypeError('Failed to fetch')));
    await user.click(await screen.findByRole('button', { name: t('form.leave.stay') }));
    await waitFor(() => expect(document.activeElement).toBe(save()));
  });
});

describe('#715: a model publish without an answer', () => {
  it('is told to take long after the processing, and ends as one without an answer', async () => {
    publishAnswers = [() => new Promise<Response>(() => undefined)];
    render(remote(i18n, '/models/m9/edit'));
    const name = await screen.findByRole('textbox', { name: t('form.name') });
    await userEvent.setup().type(name, '!');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    const user = userEvent.setup({ advanceTimers: (ms) => void vi.advanceTimersByTime(ms) });
    await user.click(screen.getByRole('button', { name: t('form.publish') }));
    await waitFor(() => expect(calls('POST', '/api/models/m9/publish')).toBe(1));
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    // #764: said in the bar, in sight from anywhere on the page, and the pressed button keeps the keyboard.
    const bar = screen.getByRole('region', { name: t('form.bar') });
    expect(within(bar).getByText(i18n.t('common:save.slow.title'))).toBeTruthy();
    const pressed = within(bar).getByRole('button', { name: new RegExp(t('form.publish')) });
    expect(pressed.hasAttribute('disabled')).toBe(false);
    expect(pressed.getAttribute('aria-disabled')).toBe('true');
    await act(() => vi.advanceTimersByTimeAsync(80_000));
    expect(await screen.findByText(t('form.publishFailed.title'))).toBeTruthy();
  });
});

describe('the browser’s Back leaving the model form', () => {
  it('asks; staying keeps the form, leaving goes back', async () => {
    const user = userEvent.setup();
    render(browserRemote(i18n, '/models'));
    await act(async () => void (await goTo('/models/new')));
    const name = await screen.findByRole('textbox', { name: t('form.name') });
    await user.type(name, 'Rozepsaný');
    await browserStep(-1);
    await screen.findByRole('alertdialog', { name: t('form.leave.title') });
    await user.click(screen.getByRole('button', { name: t('form.leave.stay') }));
    expect(screen.getByTestId('where').textContent).toBe('/models/new');
    expect(window.location.pathname).toBe('/models/new');
    expect(name).toHaveProperty('value', 'Rozepsaný');

    await browserStep(-1);
    await user.click(await screen.findByRole('button', { name: t('form.leave.leave') }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models'));
    expect(window.location.pathname).toBe('/models');
  });
});

describe('the quiet check of the form (#994)', () => {
  const panel = () => within(screen.getByRole('region', { name: t('check.title') }));

  it('a new form says neutrally what is left; a refused save lists it by the buttons and marks the name', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    const name = await screen.findByRole('textbox', { name: t('form.name') });
    const left = `${t('check.remaining')} ${t('check.todo.name')}, ${t('check.todo.file')}`;
    expect(panel().getByRole('status').textContent).toBe(left);
    expect(panel().queryByRole('button', { name: t('check.list') })).toBeNull();
    expect(name.getAttribute('aria-invalid')).toBeNull();
    await user.click(panel().getByRole('button', { name: t('check.todo.name') }));
    expect(document.activeElement).toBe(name);

    const save = screen.getByRole<HTMLButtonElement>('button', { name: t('form.saveDraft') });
    expect(save.disabled).toBe(false);
    await user.click(save);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(t('form.blocked'));
    expect(document.activeElement?.contains(alert)).toBe(true);
    expect(within(alert).getByRole('button', { name: t('check.FORM_MODEL_MISSING') })).toBeTruthy();
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(calls('POST', '/api/models')).toBe(0);

    await user.click(within(alert).getByRole('button', { name: t('check.FORM_NAME_MISSING') }));
    expect(document.activeElement).toBe(name);
  });

  /** The upload of the next file ends when the returned function is called. */
  function heldUpload() {
    const real = vi.mocked(uploadFile).getMockImplementation()!;
    let end!: () => void;
    vi.mocked(uploadFile).mockImplementationOnce(
      (...args) => new Promise((done, failed) => (end = () => void real(...args).then(done, failed))),
    );
    return () => act(async () => end());
  }
  async function namedWithFile() {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new'));
    await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'n');
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, objWithUv());
    return user;
  }

  it('a file on its way is said neutrally, not counted as an error', async () => {
    heldUpload();
    await namedWithFile();
    expect(await panel().findByText(t('check.waiting'))).toBeTruthy();
    expect(panel().getByRole('status').textContent).not.toContain(t('form.checkSummary', { errors: 1, warnings: 0 }));
  });

  it('the refusal of a save during an upload goes away with it; the keyboard goes back to the pressed button', async () => {
    const end = heldUpload();
    const user = await namedWithFile();
    const draft = screen.getByRole('button', { name: t('form.saveDraft') });
    await user.click(draft);
    expect(document.activeElement!.contains(screen.getByRole('alert'))).toBe(true);
    await end();
    await waitFor(() => expect(screen.queryByText(t('form.blocked'))).toBeNull());
    expect(document.activeElement).toBe(draft);
  });

  it('with errors the line of the check says only the errors', () => {
    expect(t('form.checkSummary', { errors: 2, warnings: 0 })).toBe('2 chyby brání uložení');
  });

  it('a model without a texture is said in words', () => {
    expect(t('check.recognised', { type: 'OBJ', count: 0 })).toBe('Model rozpoznán: OBJ bez textury');
    expect(t('check.recognised', { type: 'OBJ', count: 2 })).toBe('Model rozpoznán: OBJ s 2 texturami');
  });
});
