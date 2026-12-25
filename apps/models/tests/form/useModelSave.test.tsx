// @vitest-environment jsdom
// The model form's save on its own (#553): what is sent, what becomes of a failure or a save that ends after the form
// was left, and what a save keeps of the chosen files. Over the real files of the form, without the form.
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { useRef, useState, type ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Model } from '@mish/api-client/models';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { showToast } from '@mish/ui/toast';
import { buildTree, mainKeyFor, storedEntries, storedMode, type FileEntry } from '../../src/form/files';
import { useModelSave } from '../../src/form/useModelSave';
import { useUploads } from '../../src/form/useUploads';
import { fakeAuth, tokensFor } from '../auth';
import { events, loadI18n, shellQueryClient } from '../render';

vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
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
afterEach(() => cleanup());

/** The hook as the form holds it: `opened` is the edited model, `added` the files chosen since. */
function form(opened?: Model, added: FileEntry[] = []) {
  const onCreated = vi.fn();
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
      const barRef = useRef<HTMLDivElement>(null);
      const save = useModelSave({
        opened,
        reloaded: false,
        basePath: '/models',
        events,
        onCreated,
        reload: async () => undefined,
        fields: { name, description: '', orientation: null, mainChoice: null },
        uploads,
        built: tree,
        unplaced,
        checks: { errors: [], warnings: [], pending: 0 },
        barRef,
        focusFile: () => {},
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
  return { view, now, rename, press, run, onCreated };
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
    expect(f.now().save.state).toMatchObject({ conflict: null, returnTo: { button: 'draft' } });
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
