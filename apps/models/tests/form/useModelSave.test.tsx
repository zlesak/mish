// @vitest-environment jsdom
// The model form's save on its own (#553): what is sent, what becomes of a failure or a save that ends after the form
// was left, and what a save keeps of the chosen files. Over the real files of the form, without the form.
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { useRef, useState, type ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { followOperation } from '@mish/api-client';
import type { Model } from '@mish/api-client/models';
import { SessionUserChangedError } from '@mish/auth';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { showToast } from '@mish/ui/toast';
import {
  buildTree,
  mainKeyFor,
  storedEntries,
  storedMode,
  toStoredTree,
  type FileEntry,
  type FormFinding,
} from '../../src/form/files';
import { useModelSave } from '../../src/form/useModelSave';
import { useUploads } from '../../src/form/useUploads';
import { fakeAuth, tokensFor } from '../auth';
import { events, loadI18n, shellQueryClient } from '../render';

vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));

vi.mock('@mish/api-client', async (original) => ({
  ...(await original<typeof import('@mish/api-client')>()),
  followOperation: vi.fn(),
}));

const stored = {
  id: 'm9',
  name: 'Koule',
  state: 'draft',
  processingState: 'ready',
  version: 1,
  model: { id: 'f1', name: 'koule.obj', senseType: 'MODEL', relatedFiles: [] },
} as Model;

/** A checked and uploaded file, as useUploads holds it. */
const uploaded = (name: string, type: 'obj' | 'png'): FileEntry => ({
  key: name,
  file: new File(['x'], name),
  check: { type, errors: [], warnings: [] },
  status: 'clean',
  progress: 100,
  uploadId: `u-${name}`,
  idempotencyKey: `k-${name}`,
  label: name,
});

type Answer = () => Response | Promise<Response>;
/** Answers by "METHOD path"; anything else succeeds. */
let answers: Record<string, Answer>;
let requests: { line: string; key: string | null; body: Record<string, unknown> }[];
let server: Model;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  });
const problem = (status: number, code: string) => () => json({ type: 'x', title: code, status, code }, status);
const lost = (): never => {
  throw new TypeError('Failed to fetch');
};
const processed = (state: string) =>
  json({ id: 'p', kind: 'model-processing', state, created: 'x', resource: { type: 'model', id: 'm9' } }, 202);
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const line = `${init?.method ?? 'GET'} ${url.pathname}`;
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
  requests.push({ line, key: new Headers(init?.headers).get('Idempotency-Key'), body });
  const answer = answers[line];
  if (answer) return answer();
  if (line === 'POST /api/models/m9/impact')
    return json({ quizzes: [], chapters: [], relinked: [], removed: [], added: [] });
  if (line === 'POST /api/models' || line === 'PUT /api/models/m9') return processed('succeeded');
  if (line === 'POST /api/models/m9/publish') return json({ ...server, state: 'published' });
  return json(server);
});
const lines = () => requests.map((r) => r.line);
const gated = (answer: Answer) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  return { answer: () => gate.then(answer), release: () => release() };
};

let i18n: I18n;
const t = (key: string) => i18n.t(`models:${key}`);
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'Alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
});
beforeEach(() => {
  answers = {};
  requests = [];
  server = stored;
  vi.mocked(showToast).mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.body.replaceChildren();
});

const NO_ORIGIN = { author: '', source: '', license: '' };

/** The hook as the form holds it: `opened` is the edited model, `added` the files chosen since. */
function form(opened?: Model, added: FileEntry[] = []) {
  const onCreated = vi.fn();
  const focusFile = vi.fn();
  const onRefused = vi.fn();
  /** What the form's check says now; `recheck` renders with it. */
  const checks = { errors: [] as FormFinding[], warnings: [] as FormFinding[], pending: 0 };
  const bar = document.createElement('div');
  bar.innerHTML = '<button data-save-button="draft"></button><button data-save-button="main"></button>';
  document.body.append(bar);
  const client = shellQueryClient();
  const initial = [
    ...storedEntries(
      opened?.model,
      () => undefined,
      () => undefined,
    ),
    ...added,
  ];
  const view = renderHook(
    () => {
      const [name, setName] = useState(opened?.name ?? 'Nová');
      const uploads = useUploads(undefined, initial, storedMode(opened?.model));
      const { tree, unplaced } = buildTree(
        uploads.entries,
        uploads.mode,
        mainKeyFor(uploads.entries, null, uploads.mode),
      );
      const barRef = useRef(bar);
      const save = useModelSave({
        opened,
        reloaded: false,
        basePath: '/models',
        events,
        onCreated,
        reload: async () => undefined,
        fields: {
          name,
          description: '',
          orientation: null,
          origin: NO_ORIGIN,
          mainChoice: null,
        },
        uploads,
        built: tree,
        unplaced,
        checks,
        barRef,
        focusFile,
        onRefused,
      });
      return { save, uploads, setName, where: useLocation().pathname };
    },
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <I18nextProvider i18n={i18n}>
          <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={['/models/form']}>{children}</MemoryRouter>
          </QueryClientProvider>
        </I18nextProvider>
      ),
    },
  );
  const now = () => view.result.current;
  const rename = (name: string) => act(() => now().setName(name));
  /** Presses a save button; `end` waits for what it started. */
  const press = async (publish = false) => {
    let running!: Promise<unknown>;
    await act(async () => void (running = now().save.requestSave(publish)));
    return () => act(async () => void (await running));
  };
  const run = async (publish = false) => (await press(publish))();
  const recheck = (change: Partial<typeof checks>) => {
    Object.assign(checks, change);
    view.rerender();
  };
  const remove = (key: string) => act(async () => now().uploads.remove(key));
  /** The pressed save button that has the focus. */
  const focused = () => (document.activeElement as HTMLElement).dataset['saveButton'];
  return { view, now, rename, press, run, onCreated, onRefused, focusFile, recheck, remove, focused };
}
const toasts = () => vi.mocked(showToast).mock.calls.map(([toast]) => toast);

describe('useModelSave', () => {
  it('a change of the name alone is one write over the version read, and the form is left', async () => {
    const f = form(stored);
    await f.rename('Koule II');
    await f.run();
    expect(lines()).toEqual(['PUT /api/models/m9']);
    expect(requests[0]!.body).toEqual({ name: 'Koule II', studentDescription: null, orientation: null, version: 1 });
    expect(f.now().where).toBe('/models/m9');
    expect(toasts()).toEqual([{ tone: 'success', title: t('form.saved') }]);
  });

  it('a new file: the question about its impact first, then the save with the tree', async () => {
    const f = form(stored, [uploaded('barvy.png', 'png')]);
    await f.run();
    expect(lines()).toEqual(['POST /api/models/m9/impact', 'PUT /api/models/m9']);
    expect(requests[1]!.body['files']).toEqual(requests[0]!.body['files']);
    expect(f.now().save.state.checking).toBe(false);
  });

  it('an impact waits for the teacher; going back sends nothing and keeps the file', async () => {
    answers['POST /api/models/m9/impact'] = () =>
      json({ quizzes: [], chapters: [], relinked: [], removed: [{ areaId: 'a', textureId: 't' }], added: [] });
    const f = form(stored, [uploaded('barvy.png', 'png')]);
    await f.run(true);
    expect(f.now().save.state.impact).toMatchObject({ publish: true });
    expect(f.now().save.sending).toBe(false);
    await act(async () => f.now().save.dismissImpact());
    expect(f.now().save.state).toMatchObject({ impact: null, returnTo: { button: 'main' } });
    expect(lines()).toEqual(['POST /api/models/m9/impact']);
    expect(f.now().uploads.entries).toHaveLength(2);
  });

  it('a version conflict opens the dialog, without an error beside it', async () => {
    answers['PUT /api/models/m9'] = problem(409, 'VERSION_CONFLICT');
    const f = form(stored);
    await f.rename('Koule II');
    await f.run();
    expect(f.now().save.state).toMatchObject({ conflict: { saved: false }, error: null, saving: null });
    await act(async () => f.now().save.dismissConflict());
    expect(f.now().save.state.conflict).toBeNull();
    expect(f.focused()).toBe('draft');
  });

  it.each([
    [422, 'VALIDATION_FAILED'],
    [429, 'RATE_LIMITED'],
  ])('a refusal (%i) is said and the form stays unsaved', async (status, code) => {
    answers['PUT /api/models/m9'] = problem(status, code);
    const f = form(stored);
    await f.rename('Koule II');
    await f.run();
    expect(f.now().save.state.error).toMatchObject({ code });
    expect(f.now().save.dirty).toBe(true);
    expect(f.now().where).toBe('/models/form');
  });

  it('no answer (500, the network): the model is read, and what it does not hold is not called saved', async () => {
    for (const answer of [problem(500, 'INTERNAL_ERROR'), lost]) {
      requests = [];
      answers['PUT /api/models/m9'] = answer;
      const f = form(stored);
      await f.rename('Koule II');
      await f.run();
      expect(lines()).toEqual(['PUT /api/models/m9', 'GET /api/models/m9']);
      expect(f.now().save.state.error).not.toBeNull();
      expect(f.now().save.state.saving).toBeNull();
      cleanup();
    }
  });

  it('no answer, but the model holds the edit: saved', async () => {
    answers['PUT /api/models/m9'] = () => {
      server = { ...stored, name: 'Koule II', version: 2 };
      return lost();
    };
    const f = form(stored);
    await f.rename('Koule II');
    await f.run();
    expect(f.now().where).toBe('/models/m9');
  });

  it('a create without an answer is repeated under its key', async () => {
    answers['POST /api/models'] = lost;
    const f = form(undefined, [uploaded('koule.obj', 'obj')]);
    await f.run();
    expect(f.now().save.state.error).not.toBeNull();
    delete answers['POST /api/models'];
    await f.run();
    const creates = requests.filter((r) => r.line === 'POST /api/models');
    expect(creates.at(-1)!.key).toBe(creates[0]!.key);
    expect(f.now().where).toBe('/models/m9');
  });

  it('a failed processing keeps the chosen files and says the edit itself was taken', async () => {
    answers['PUT /api/models/m9'] = () => processed('failed');
    const f = form(stored, [uploaded('barvy.png', 'png')]);
    await f.run();
    expect(f.now().save.state).toMatchObject({ filesFailed: true, filesUnknown: false });
    expect(f.now().uploads.entries.map((e) => Boolean(e.stored))).toEqual([true, false]);
    expect(f.now().save.dirty).toBe(true);
  });

  it('typed while saving: the form stays, and the sent files are stored ones from then on', async () => {
    const write = gated(() => processed('succeeded'));
    answers['PUT /api/models/m9'] = write.answer;
    const f = form(stored, [uploaded('barvy.png', 'png')]);
    const end = await f.press();
    await waitFor(() => expect(lines()).toContain('PUT /api/models/m9'));
    await f.rename('Psáno dál');
    write.release();
    await end();
    expect(f.now().uploads.entries.map((e) => Boolean(e.stored))).toEqual([true, true]);
    expect(f.now().save.dirty).toBe(true);
    expect(toasts()).toEqual([{ tone: 'warning', title: t('form.savedEarlier') }]);
  });

  it('a refused publish of a saved edit: the next press only publishes', async () => {
    answers['POST /api/models/m9/publish'] = problem(422, 'VALIDATION_FAILED');
    const f = form(stored);
    await f.rename('Koule II');
    await f.run(true);
    expect(f.now().save.state.publishError).toMatchObject({ edited: true });
    delete answers['POST /api/models/m9/publish'];
    requests = [];
    await f.run(true);
    expect(lines()).toEqual(['POST /api/models/m9/publish']);
    expect(requests[0]!.body).toEqual({ version: 2 });
  });

  it('a save that ends after the form was left says what became of it', async () => {
    const write = gated(problem(403, 'NOT_PERMITTED'));
    answers['PUT /api/models/m9'] = write.answer;
    const f = form(stored);
    await f.rename('Koule II');
    let running!: Promise<unknown>;
    await act(async () => void (running = f.now().save.requestSave(false)));
    f.view.unmount();
    write.release();
    await act(async () => void (await running));
    expect(toasts()).toEqual([{ tone: 'warning', title: t('form.left.notSaved'), description: 'Koule II' }]);
  });
});

const impacts = () => requests.filter((r) => r.line === 'POST /api/models/m9/impact');
const puts = () => requests.filter((r) => r.line === 'PUT /api/models/m9');
const refusedUpload = () =>
  json({ status: 422, code: 'VALIDATION_FAILED', errors: [{ pointer: '/files', code: 'UPLOAD_UNKNOWN' }] }, 422);
const warning = { code: 'TEXTURE_LARGE', severity: 'warning', fileKey: 'barvy.png' } as unknown as FormFinding;

/** A save with a new picture whose processing the form does not learn the end of. */
async function unknownEnd(added = [uploaded('barvy.png', 'png')]) {
  answers['PUT /api/models/m9'] = () => processed('running');
  vi.mocked(followOperation).mockResolvedValue({
    reason: 'unreachable',
    operation: { id: 'p', kind: 'model-processing', state: 'running', created: 'x' },
  } as never);
  const f = form(stored, added);
  await f.run();
  expect(f.now().save.state.error).not.toBeNull();
  delete answers['PUT /api/models/m9'];
  // The server has processed the files meanwhile.
  server = { ...stored, version: 2, model: toStoredTree(puts()[0]!.body['files'] as never) } as Model;
  requests = [];
  return f;
}

describe('useModelSave: a press after a processing whose end is not known', () => {
  it('finds the files on the server, takes them over and saves without sending them again', async () => {
    const f = await unknownEnd();
    await f.run();
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(lines()).toEqual(['GET /api/models/m9', 'PUT /api/models/m9']);
    expect(puts()[0]!.body).not.toHaveProperty('files');
    expect(puts()[0]!.body['version']).toBe(2);
  });

  it('a file removed meanwhile is said, the old failure is not, and nothing is sent', async () => {
    const f = await unknownEnd();
    await f.remove('barvy.png');
    await f.run();
    expect(lines()).toEqual(['GET /api/models/m9']);
    expect(toasts().at(-1)).toMatchObject({ title: t('form.removedSaved.title') });
    expect(f.now().save.state.error).toBeNull();
  });

  it('takes no second press while the model is read', async () => {
    const f = await unknownEnd();
    const read = gated(() => json(server));
    answers['GET /api/models/m9'] = read.answer;
    const end = await f.press();
    expect(f.now().save.sending).toBe(true);
    read.release();
    await end();
  });

  it('a form left during the read still sends the save and says what became of it', async () => {
    const f = await unknownEnd();
    const read = gated(() => json(server));
    answers['GET /api/models/m9'] = read.answer;
    answers['PUT /api/models/m9'] = problem(403, 'NOT_PERMITTED');
    const end = await f.press();
    f.view.unmount();
    read.release();
    await end();
    expect(puts()).toHaveLength(1);
    expect(toasts().at(-1)).toMatchObject({ title: t('form.left.notSaved') });
  });

  it.each([
    ['still processing', () => json({ ...server, processingState: 'processing' })],
    ['unreadable', lost],
  ])('a model that is %s is not taken over: the files go again', async (_, read) => {
    const f = await unknownEnd();
    answers['GET /api/models/m9'] = read;
    await f.run();
    expect(puts()[0]!.body).toHaveProperty('files');
  });

  it('files refused as unknown while the earlier ones are processed: said as processing', async () => {
    const f = await unknownEnd();
    answers['GET /api/models/m9'] = () => json({ ...server, processingState: 'processing' });
    answers['POST /api/models/m9/impact'] = refusedUpload;
    await f.run();
    expect(f.now().save.state.error).toEqual({ code: 'MODEL_PROCESSING' });
    expect(puts()).toEqual([]);
  });

  it('the press waits for files still checked, then goes on', async () => {
    const f = await unknownEnd();
    f.recheck({ pending: 1 });
    await f.run();
    expect(lines()).toEqual(['GET /api/models/m9']);
    await act(async () => f.recheck({ pending: 0 }));
    await waitFor(() => expect(puts()).toHaveLength(1));
  });

  it('a waiting press that meets an error gives the file at fault the keyboard', async () => {
    const f = await unknownEnd();
    f.recheck({ pending: 1 });
    await f.run();
    await act(async () => f.recheck({ pending: 0, errors: [{ ...warning, severity: 'error' }] }));
    expect(f.focusFile).toHaveBeenCalledWith('barvy.png');
    expect(puts()).toEqual([]);
  });

  it('a waiting press that meets an error of no file is refused aloud', async () => {
    const f = await unknownEnd();
    f.recheck({ pending: 1 });
    await f.run();
    const unnamed = { code: 'FORM_NAME_MISSING', severity: 'error' } as FormFinding;
    await act(async () => f.recheck({ pending: 0, errors: [unnamed] }));
    expect(f.onRefused).toHaveBeenCalledTimes(1);
    expect(puts()).toEqual([]);
  });
});

describe('useModelSave: the question about new files', () => {
  const two = () => [uploaded('barvy.png', 'png'), uploaded('druha.png', 'png')];

  it('a press that waits for files still checked outlives another press whose question got no answer', async () => {
    const answer = () => json({ quizzes: [], chapters: [], relinked: [], removed: [], added: [] });
    const first = gated(answer);
    answers['POST /api/models/m9/impact'] = first.answer;
    const f = form(stored, two());
    const end = await f.press();
    await f.remove('druha.png');
    f.recheck({ pending: 1 });
    first.release();
    await end();
    expect(puts()).toEqual([]);
    const second = gated(lost);
    answers['POST /api/models/m9/impact'] = second.answer;
    const again = await f.press();
    await act(async () => f.recheck({ pending: 0 }));
    answers['POST /api/models/m9/impact'] = answer;
    second.release();
    await again();
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(impacts()).toHaveLength(3);
    expect(JSON.stringify(puts()[0]!.body)).not.toContain('u-druha.png');
  });

  it('a publish that waited for the check asks about a warning that came meanwhile', async () => {
    const question = gated(() => json({ quizzes: [], chapters: [], relinked: [], removed: [], added: [] }));
    answers['POST /api/models/m9/impact'] = question.answer;
    const f = form(stored, two());
    const end = await f.press(true);
    await f.remove('druha.png');
    f.recheck({ pending: 1 });
    question.release();
    await end();
    await act(async () => f.recheck({ pending: 0, warnings: [warning] }));
    expect(f.now().save.state.askPublish).toBe(true);
    expect(puts()).toEqual([]);
  });

  it.each([
    ['a version conflict opens the dialog', problem(409, 'VERSION_CONFLICT'), stored, { saved: false }, null],
    [
      'a file gone under a newer version is a conflict',
      refusedUpload,
      { ...stored, version: 7 },
      { saved: false },
      null,
    ],
    ['a file gone under this version is named', refusedUpload, stored, null, { code: 'FILE_GONE' }],
    ['a refusal is said', problem(403, 'NOT_PERMITTED'), stored, null, { code: 'NOT_PERMITTED' }],
  ])('%s, and nothing is sent', async (_, answer, found, conflict, error) => {
    answers['POST /api/models/m9/impact'] = answer;
    server = found as Model;
    const f = form(stored, two());
    await f.run();
    expect(f.now().save.state.conflict).toEqual(conflict);
    if (error) expect(f.now().save.state.error).toMatchObject(error);
    else expect(f.now().save.state.error).toBeNull();
    expect(puts()).toEqual([]);
  });

  it.each([
    ['refused', problem(409, 'VERSION_CONFLICT')],
    ['answered with an impact', () => json({ quizzes: [], chapters: [], relinked: [], removed: [{}], added: [] })],
  ])('left while it is out and then %s: nothing is sent, and it says so', async (_, answer) => {
    const question = gated(answer);
    answers['POST /api/models/m9/impact'] = question.answer;
    const f = form(stored, two());
    const end = await f.press();
    f.view.unmount();
    question.release();
    await end();
    expect(toasts()).toEqual([{ tone: 'warning', title: t('form.left.notSaved'), description: 'Koule' }]);
    expect(puts()).toEqual([]);
  });

  it('unanswered after an unknown publish: it is still the publish that is not known', async () => {
    answers['POST /api/models/m9/publish'] = lost;
    answers['GET /api/models/m9'] = lost;
    const f = form(stored, two());
    await f.run(true);
    expect(f.now().save.publishUnknown).toBe(true);
    await f.remove('druha.png');
    answers['POST /api/models/m9/impact'] = lost;
    await f.run();
    expect(f.now().save.state.publishError).toHaveProperty('error');
    expect(f.now().save.state.error).toBeNull();
  });
});

describe('useModelSave: beside the save', () => {
  /** A refused publish of a saved edit, then the read of the model. */
  async function refusedPublish(found: Partial<Model>) {
    answers['POST /api/models/m9/publish'] = problem(422, 'VALIDATION_FAILED');
    server = { ...stored, ...found } as Model;
    const f = form(stored);
    await f.rename('Koule II');
    await f.run(true);
    await waitFor(() => expect(lines()).toContain('GET /api/models/m9'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    return f;
  }

  it('a publish said to have failed but stored after all is taken, and no failure stays', async () => {
    const f = await refusedPublish({ version: 3, state: 'published' });
    expect(f.now().save.model).toMatchObject({ state: 'published', version: 3 });
    expect(f.now().save.state.publishError).toBeNull();
  });

  it.each([
    [2, 'server'],
    [5, 'Koule II'],
  ])('the read after a failed publish is taken only at this version (read %i)', async (version, name) => {
    const f = await refusedPublish({ version, name: 'server' });
    expect(f.now().save.model!.name).toBe(name);
    expect(f.now().save.state.publishError).not.toBeNull();
  });

  it('the question about leaving gives way to the conflict the save meets', async () => {
    const write = gated(problem(409, 'VERSION_CONFLICT'));
    answers['PUT /api/models/m9'] = write.answer;
    const f = form(stored);
    await f.rename('Koule II');
    const end = await f.press();
    await act(async () => f.now().save.cancel());
    expect(f.now().save.guard.pending).not.toBeNull();
    write.release();
    await end();
    await waitFor(() => expect(f.now().save.guard.pending).toBeNull());
  });

  it('a save without an answer for long is said to take long, a processing that runs is not', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const write = gated(() => processed('running'));
    let finish!: () => void;
    vi.mocked(followOperation).mockReturnValue(
      new Promise((resolve) => (finish = () => resolve({ reason: 'unreachable', operation: undefined } as never))),
    );
    answers['PUT /api/models/m9'] = write.answer;
    const f = form(stored);
    await f.rename('Koule II');
    const end = await f.press();
    await act(async () => void vi.advanceTimersByTime(16_000));
    expect(f.now().save.takesLong).toBe(true);
    await act(async () => write.release());
    await waitFor(() => expect(f.now().save.state.saving?.operation).toBeDefined());
    await act(async () => void vi.advanceTimersByTime(16_000));
    expect(f.now().save.takesLong).toBe(false);
    await act(async () => finish());
    await end();
  });
});

describe('useModelSave: one save at a time', () => {
  it('a second press while the save runs sends nothing', async () => {
    const write = gated(() => processed('succeeded'));
    answers['PUT /api/models/m9'] = write.answer;
    const f = form(stored);
    await f.rename('Koule II');
    const end = await f.press();
    const again = await f.press();
    write.release();
    await end();
    await again();
    expect(puts()).toHaveLength(1);
  });

  it('the next press after a failed save sends again', async () => {
    answers['PUT /api/models/m9'] = problem(403, 'NOT_PERMITTED');
    const f = form(stored);
    await f.rename('Koule II');
    await f.run();
    await f.run();
    expect(puts()).toHaveLength(2);
  });
});

describe('useModelSave: the answer comes after the form was left', () => {
  const another = (): never => {
    throw new SessionUserChangedError();
  };

  it.each([
    ['no answer', lost, 'form.left.saveUnknown'],
    ['a version conflict', problem(409, 'VERSION_CONFLICT'), 'form.left.saveConflict'],
    ['another person signed in', another, 'form.left.saveUnknown'],
    ['a success', () => processed('succeeded'), 'form.saved'],
  ])('%s is said with the name of the model', async (_, outcome, key) => {
    const write = gated(outcome);
    answers['PUT /api/models/m9'] = write.answer;
    answers['GET /api/models/m9'] = lost;
    const f = form(stored);
    await f.rename('Koule II');
    const end = await f.press();
    f.view.unmount();
    write.release();
    await end();
    expect(toasts().at(-1)).toMatchObject({ title: t(key), description: 'Koule II' });
  });

  it('the read before the write fails: nothing was sent, so it is said as not saved', async () => {
    const read = gated(lost);
    let reads = 0;
    answers['GET /api/models/m9'] = () => (++reads === 1 ? json(stored) : read.answer());
    const f = form({ ...stored, processingState: 'processing' } as Model, [uploaded('barvy.png', 'png')]);
    const end = await f.press();
    await waitFor(() => expect(reads).toBe(2));
    f.view.unmount();
    read.release();
    await end();
    expect(puts()).toEqual([]);
    expect(toasts()).toEqual([{ tone: 'warning', title: t('form.left.notSaved'), description: 'Koule' }]);
  });
});
