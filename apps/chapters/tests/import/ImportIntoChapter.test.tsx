// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useImperativeHandle } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { showToast } from '@mish/ui/toast';
import { UploadInterruptedError } from '@mish/api-client';
import type { Operation } from '@mish/api-client/operations';
import type { ChapterContent } from '@mish/content';
import type { I18n } from '@mish/i18n';
import { ApiError } from '@mish/api-client';
import type { DraftRecord, DraftStore } from '@mish/ui/local-draft';
import type { ContentEditorProps } from '../../src/editor/adapter';
import { fakeAuth, tokensFor } from '../auth';
import { focusedOutcome } from '../focus';
import { events, loadI18n, remote, testQueryClient } from '../render';

// PV-12 (#52, R93, CH-040): "Importovat z Moodle" in the editor of an existing chapter. The listing's dialog with the
// chapter as the target: no model to choose, "Přidat na konec" / "Nahradit obsah" over the version the editor shows,
// the result described as a change of this chapter, and the editor starting again from the new version.

const flags = vi.hoisted(() => ({ on: true }));
/** The chapter cannot be read. */
const reading = { fails: false };
vi.mock('@mish/flags/web', () => ({ useFlag: () => flags.on }));

const editor: { props?: ContentEditorProps; current: ChapterContent } = { current: { blocks: [] } };
vi.mock('../../src/editor/content', () => ({
  ContentEditor: function FakeEditor(props: ContentEditorProps) {
    editor.props = props;
    useImperativeHandle(props.ref, () => ({
      save: async () => editor.current,
      flush: () => undefined,
      focusBlock: () => undefined,
      lostPictures: () => 0,
      showBlock: () => undefined,
      showOutline: () => undefined,
      insertAreaLink: () => undefined,
    }));
    return (
      <>
        {props.head}
        <div role="textbox" aria-label={props.label} />
        {props.aside}
      </>
    );
  },
}));
vi.mock('../../src/reader/SceneView', () => ({ default: () => <p>scene</p> }));

// The browser's IndexedDB does not exist in jsdom: the editor's local draft gets a memory store (as ChapterEditor.test).
const drafts = vi.hoisted(() => ({ store: null as null | (DraftStore & { data: Map<string, DraftRecord> }) }));
vi.mock('@mish/ui/local-draft', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mish/ui/local-draft')>();
  drafts.store = actual.createMemoryStore();
  return { ...actual, useLocalDraft: (o: object) => actual.useLocalDraft({ ...o, store: drafts.store! } as never) };
});

const upload = vi.hoisted(() => ({
  calls: [] as { into: unknown; fileName: string }[],
  keys: [] as string[],
  refuse: null as unknown,
  /** The upload is never answered. */
  hang: false,
}));
vi.mock('../../src/import/startImport', () => ({
  IMPORT_URL: '/api/chapters/imports/moodle',
  startImport: vi.fn(
    async (args: { file: File; into: unknown; idempotencyKey: string; onProgress?: (p: number) => void }) => {
      args.onProgress?.(100);
      upload.calls.push({ into: args.into, fileName: args.file.name });
      upload.keys.push(args.idempotencyKey);
      if (upload.hang) return new Promise(() => undefined);
      if (upload.refuse) throw upload.refuse;
      return { id: 'op-1', kind: 'chapter-import-moodle', state: 'queued', created: '2026-12-14T10:00:00Z' };
    },
  ),
}));

vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));

// `gate`: the operation finishes only when the test opens it (the import still runs when the dialog is closed).
const stream = vi.hoisted(() => ({ final: null as unknown, gate: null as Promise<void> | null }));
vi.mock('@mish/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/api-client')>()),
  followOperation: vi.fn(async (_id: string, options: { onOperation: (o: unknown) => void }) => {
    await Promise.resolve();
    if (stream.gate) await stream.gate;
    options.onOperation(stream.final);
    return { reason: 'finished', operation: stream.final };
  }),
}));

// #426: the model names' lookup answers only when the test opens this gate (a slow request after the reload).
const names: { gate: Promise<void> | null } = { gate: null };

const h1 = (id: string, text: string) => ({ id, type: 'header' as const, data: { text, level: 1 as const } });
const para = (id: string, text: string) => ({ id, type: 'paragraph' as const, data: { text } });
let stored: Record<string, unknown>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`chapters:${key}`, options);

beforeAll(async () => {
  i18n = await loadI18n();
  await import('../../src/editor/ChapterEditorPage');
  await import('../../src/import/MoodleImportDialog');
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/drop-zone')]);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'https://app');
      if (url.pathname === '/api/chapters/c1')
        return reading.fails ? json({ status: 503, code: 'SERVICE_UNAVAILABLE' }, 503) : json(stored);
      if (url.pathname === '/api/chapters/c1/access-grants') return json([]);
      if (url.pathname === '/api/models/batch') {
        if (names.gate) await names.gate;
        const ids = url.searchParams.getAll('ids');
        return json(
          [
            { id: 'femur', name: 'Stehenní kost', otherTextures: [] },
            { id: 'tibia', name: 'Holenní kost', otherTextures: [] },
            { id: 'ulna', name: 'Loketní kost', otherTextures: [] },
          ].filter((m) => ids.includes(m.id)),
        );
      }
      if (url.pathname === '/api/quizzes') return json({ elements: [], total: 0, page: 0 });
      return json({ elements: [], total: 0, page: 0 });
    }),
  );
  // #403: no synchronous requestAnimationFrame stub here (the editor suites have one). React Aria's FocusScope checks
  // the focus in a frame after a blur; run inside the blur it sees <body> and pulls the focus back to the dialog, so
  // the dialog's own focus move to its outcome would never hold.
});
beforeEach(async () => {
  flags.on = true;
  upload.calls = [];
  upload.refuse = null;
  upload.hang = false;
  stream.gate = null;
  names.gate = null;
  reading.fails = false;
  drafts.store!.data.clear();
  editor.props = undefined;
  stored = {
    id: 'c1',
    name: 'Stehenní kost',
    description: null,
    version: 3,
    state: 'published',
    ownerId: 'alice-sub',
    mainModelId: 'femur',
    modelIds: ['femur'],
    subchapterModels: [],
    content: { blocks: [h1('s1', 'Hlavice'), para('p1', 'Text.')] },
  };
  editor.current = stored['content'] as ChapterContent;
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const succeeded = (mode: 'append' | 'replace'): Operation => ({
  id: 'op-1',
  kind: 'chapter-import-moodle',
  state: 'succeeded',
  created: '2026-12-14T10:00:00Z',
  resource: { type: 'chapter', id: 'c1', location: '/api/chapters/c1' },
  result: { chapterId: 'c1', mode, subchapters: 2, images: 1, skipped: [] },
});

/** The local draft of chapter c1 (written by the editor while the teacher types). */
/** The chapter's local records: its own, and one set aside while it is on offer. */
const c1Draft = () => [...drafts.store!.data.keys()].filter((key) => /:c1(~\d+)?$/.test(key));

/**
 * A local draft of version 3 (unsaved text), then the import dialog over version 3; the server's chapter
 * becomes version 4 with the imported subchapter.
 */
async function importWithDraft(
  mode: 'append' | 'replace' = 'append',
  final: Operation = succeeded(mode),
  client = testQueryClient(),
) {
  stream.final = final;
  // The teacher's text of version 3, kept locally (the editor writes it 5 s after typing; here it is already there).
  await drafts.store!.put('alice-sub:chapter:c1', {
    baseVersion: 3,
    savedAt: Date.now() + 1000,
    body: {
      name: 'Stehenní kost',
      description: 'rozepsané',
      mainModelId: 'femur',
      subModels: {},
      content: stored['content'],
    },
  });
  const user = userEvent.setup();
  render(remote(i18n, '/chapters/c1/edit', client));
  await screen.findByRole('heading', { level: 1, name: t('editor.title.edit') });
  await waitFor(() => expect(editor.props).toBeDefined());
  expect(c1Draft()).toHaveLength(1);
  await user.click(screen.getByRole('button', { name: t('import.open') }));
  const dialog = await screen.findByRole('dialog', { name: t('import.target.title') });
  const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
  await user.upload(input, new File(['PK'], 'kniha.zip', { type: 'application/zip' }));
  stored = { ...stored, version: 4, content: { blocks: [h1('s1', 'Hlavice'), para('p1', 'Text.'), h1('m1', 'Nová')] } };
  const emit = vi.spyOn(events, 'emit');
  await user.click(within(dialog).getByRole('button', { name: t(`import.target.${mode}`) }));
  return { user, dialog, emit };
}

/** MINOR-1 (DEVCR-PV-12): however the import ends, the editor starts from the new version and the old draft is gone. */
async function expectReloaded(emit: ReturnType<typeof vi.spyOn>) {
  await waitFor(() => expect(editor.props!.initial).toEqual(stored['content']));
  expect(c1Draft()).toEqual([]);
  expect(emit).toHaveBeenCalledWith('content:changed', { kind: 'chapter', id: 'c1' });
}

async function openImport() {
  const user = userEvent.setup();
  render(remote(i18n, '/chapters/c1/edit'));
  await screen.findByRole('heading', { level: 1, name: t('editor.title.edit') });
  await waitFor(() => expect(editor.props).toBeDefined());
  await user.click(screen.getByRole('button', { name: t('import.open') }));
  const dialog = await screen.findByRole('dialog', { name: t('import.target.title') });
  return { user, dialog };
}

/** The check no longer waits for the areas of the models. */
const areasRead = () => waitFor(() => expect(screen.queryByText(t('editor.check.checkingAreas'))).toBeNull());

describe('PV-12: Moodle import into the chapter from its editor', () => {
  it('in a chapter the editor has just created (#590): the editor starts from the imported version', async () => {
    const usual = vi.mocked(fetch).getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (init?.method !== 'POST') return usual(input, init);
      await gate;
      return json({ ...stored, version: 3, state: 'draft' }, 201);
    });
    await drafts.store!.put('alice-sub:chapter:new', {
      baseVersion: 0,
      savedAt: Date.now(),
      body: {
        name: 'Nová',
        description: '',
        mainModelId: 'femur',
        subModels: {},
        content: stored['content'],
      },
    });
    const user = userEvent.setup();
    render(remote(i18n, '/chapters/new'));
    await user.click(await screen.findByRole('button', { name: t('editor.localDraft.restore') }));
    await areasRead();
    await user.click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await user.type(screen.getByRole('textbox', { name: new RegExp(t('editor.basics.name')) }), ' dál');
    await act(async () => release());
    await user.click(await screen.findByRole('button', { name: t('import.open') }));
    const dialog = await screen.findByRole('dialog', { name: t('import.target.title') });
    stream.final = succeeded('append');
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['PK'], 'kniha.zip', { type: 'application/zip' }));
    stored = { ...stored, version: 4, content: { blocks: [h1('m1', 'Nová')] } };
    await user.click(within(dialog).getByRole('button', { name: t('import.target.append') }));
    const done = await screen.findByRole('dialog', { name: t('import.done.title') });
    await user.click(within(done).getByRole('button', { name: t('import.target.show') }));
    await waitFor(() => expect(editor.props!.initial).toEqual(stored['content']));
    vi.mocked(fetch).mockImplementation(usual);
  });

  it('no model to choose; both modes wait for the ZIP; "Přidat na konec" sends the target over the shown version', async () => {
    stream.final = succeeded('append');
    const { user, dialog } = await openImport();
    expect(within(dialog).getByText(t('import.target.intro', { name: 'Stehenní kost' }))).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: t('import.model.choose') })).toBeNull();
    // Said before the choice, for both ways: what happens to main areas (#615).
    expect(within(dialog).getByText(t('import.target.modes')).textContent).toContain('Hlavní oblasti');
    // Nothing unsaved: no warning.
    expect(within(dialog).queryByText(t('import.target.unsavedTitle'))).toBeNull();
    for (const name of [t('import.target.append'), t('import.target.replace')]) {
      const button = within(dialog).getByRole('button', { name });
      expect(button.getAttribute('disabled') ?? button.getAttribute('aria-disabled')).not.toBeNull();
    }
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['PK'], 'kniha.zip', { type: 'application/zip' }));
    stored = {
      ...stored,
      version: 4,
      content: { blocks: [h1('s1', 'Hlavice'), para('p1', 'Text.'), h1('m1', 'Nová')] },
    };
    await user.click(within(dialog).getByRole('button', { name: t('import.target.append') }));
    expect(upload.calls).toEqual([{ into: { chapterId: 'c1', version: 3, mode: 'append' }, fileName: 'kniha.zip' }]);
    const done = await screen.findByRole('dialog', { name: t('import.done.title') });
    expect(done.textContent).toContain(t('import.target.done.append', { subchapters: 2, images: 1 }));
    // Not a new draft: no "Koncept" badge, no "Vznikla kapitola".
    expect(within(done).queryByText(t('import.done.draft'))).toBeNull();
    await user.click(within(done).getByRole('button', { name: t('import.target.show') }));
    // The editor starts again from version 4 (the page keys the form on the version).
    await waitFor(() => expect(screen.queryByRole('dialog', { name: t('import.done.title') })).toBeNull());
    await waitFor(() => expect(editor.props!.initial).toEqual(stored['content']));
  });

  it('#524: the mode is part of the key: the same file over a lost answer keeps it only for the same mode', async () => {
    upload.keys = [];
    upload.refuse = new UploadInterruptedError();
    const { user, dialog } = await openImport();
    for (const mode of ['append', 'append', 'replace']) {
      const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
      await user.upload(input, new File(['PK'], 'kniha.zip', { type: 'application/zip', lastModified: 1 }));
      await user.click(within(dialog).getByRole('button', { name: t(`import.target.${mode}`) }));
      await user.click(await within(dialog).findByRole('button', { name: t('import.failed.again') }));
    }
    expect(upload.keys[1]).toBe(upload.keys[0]);
    expect(upload.keys[2]).not.toBe(upload.keys[1]);
  });

  it('#571: a lost answer says that the chapter may have the content; a retry refused as changed adds nothing', async () => {
    upload.refuse = new UploadInterruptedError();
    const { user, dialog } = await openImport();
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['PK'], 'kniha.zip', { type: 'application/zip' }));
    await user.click(within(dialog).getByRole('button', { name: t('import.target.append') }));
    const lost = await focusedOutcome(dialog, { name: t('import.failed.unknownTitle') });
    expect(lost.textContent).toContain(t('import.target.unknown'));
    upload.refuse = new ApiError({
      type: '/problems/stale-update',
      title: 'x',
      status: 409,
      code: 'VERSION_CONFLICT',
    });
    await user.click(within(dialog).getByRole('button', { name: t('import.failed.retry') }));
    expect(upload.calls[1]).toEqual(upload.calls[0]);
    const refused = await focusedOutcome(dialog, { name: t('import.target.failedTitle') });
    expect(refused.textContent).toContain(t('import.target.conflict'));
    expect(refused.textContent).not.toContain(i18n.t('errors:VERSION_CONFLICT'));
    expect(within(dialog).queryByRole('button', { name: t('import.failed.retry') })).toBeNull();
  });

  it('#571: closed once the whole file is sent: check the chapter before uploading again', async () => {
    upload.hang = true;
    vi.mocked(showToast).mockClear();
    const { user, dialog } = await openImport();
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['PK'], 'kniha.zip', { type: 'application/zip' }));
    await user.click(within(dialog).getByRole('button', { name: t('import.target.append') }));
    await user.keyboard('{Escape}');
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: t('import.failed.unknownTitle'), description: t('import.target.sentText') }),
    );
  });

  it('"Nahradit obsah" sends replace; its summary says what stayed of the subchapter models', async () => {
    stream.final = succeeded('replace');
    const { user, dialog } = await openImport();
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['PK'], 'kniha.zip', { type: 'application/zip' }));
    await user.click(within(dialog).getByRole('button', { name: t('import.target.replace') }));
    expect(upload.calls[0]!.into).toEqual({ chapterId: 'c1', version: 3, mode: 'replace' });
    const done = await screen.findByRole('dialog', { name: t('import.done.title') });
    expect(done.textContent).toContain(t('import.target.done.replace', { subchapters: 2, images: 1 }));
    expect(done.textContent).toContain(t('import.target.modelsHint'));
  });

  it('#426: after "Nahradit obsah" the reloaded editor says the model names are loading, never "Model není dostupný"', async () => {
    stream.final = succeeded('replace');
    stored = {
      ...stored,
      modelIds: ['femur', 'tibia', 'ulna'],
      subchapterModels: [
        { headingBlockId: 's1', modelId: 'tibia' },
        { headingBlockId: 's2', modelId: 'ulna' },
      ],
      content: { blocks: [h1('s1', 'Hlavice'), para('p1', 'Text.'), h1('s2', 'Tělo'), para('p2', 'Text.')] },
    };
    editor.current = stored['content'] as ChapterContent;
    const { user, dialog } = await openImport();
    const row = (id: string) => document.querySelector<HTMLElement>(`[data-row="${id}"]`);
    await waitFor(() => expect(within(row('s1')!).getByText('Holenní kost')).toBeTruthy());
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['PK'], 'kniha.zip', { type: 'application/zip' }));
    // The replaced chapter keeps the model of one subchapter: other ids, a new lookup, slow this time.
    stored = {
      ...stored,
      version: 4,
      modelIds: ['femur', 'tibia'],
      subchapterModels: [{ headingBlockId: 'm1', modelId: 'tibia' }],
      content: { blocks: [h1('m1', 'Hlavice'), para('q1', 'Nový text.')] },
    };
    let open!: () => void;
    names.gate = new Promise<void>((resolve) => (open = resolve));
    await user.click(within(dialog).getByRole('button', { name: t('import.target.replace') }));
    const done = await screen.findByRole('dialog', { name: t('import.done.title') });
    await user.click(within(done).getByRole('button', { name: t('import.close') }));
    await waitFor(() => expect(editor.props!.initial).toEqual(stored['content']));
    await waitFor(() => expect(row('m1')).not.toBeNull());
    expect(within(row('m1')!).getByText(t('editor.models.loading'))).toBeTruthy();
    expect(screen.queryByText(t('editor.models.unknown'))).toBeNull();
    await act(async () => open());
    await waitFor(() => expect(within(row('m1')!).getByText('Holenní kost')).toBeTruthy());
    expect(screen.queryByText(t('editor.models.unknown'))).toBeNull();
  });

  it('unsaved changes in the editor: the dialog warns that they will be dropped', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/chapters/c1/edit'));
    await screen.findByRole('heading', { level: 1, name: t('editor.title.edit') });
    await waitFor(() => expect(editor.props).toBeDefined());
    const changed = { blocks: [h1('s1', 'Hlavice'), para('p1', 'Text upravený.')] };
    act(() => {
      editor.current = changed;
      editor.props!.onChange(changed);
    });
    await user.click(screen.getByRole('button', { name: t('import.open') }));
    const dialog = await screen.findByRole('dialog', { name: t('import.target.title') });
    expect(within(dialog).getByText(t('import.target.unsavedTitle'))).toBeTruthy();
  });

  it('a chapter that changed meanwhile → its own title and what to do, no Moodle guide', async () => {
    stream.final = {
      ...succeeded('append'),
      state: 'failed',
      result: undefined,
      error: { type: '/problems/stale-update', title: 'x', status: 409, code: 'VERSION_CONFLICT' },
    };
    const { user, dialog } = await openImport();
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['PK'], 'kniha.zip', { type: 'application/zip' }));
    await user.click(within(dialog).getByRole('button', { name: t('import.target.append') }));
    const alert = await focusedOutcome(dialog, { name: t('import.target.failedTitle') });
    expect(alert.textContent).toContain(t('import.target.conflict'));
    // Not the general advice to make the change again: the first import may be what changed the chapter.
    expect(alert.textContent).not.toContain(i18n.t('errors:VERSION_CONFLICT'));
    expect(alert.textContent).not.toContain(t('import.failed.guide'));
  });

  it.each(['append', 'replace'] as const)(
    '#978: %s with nothing to take over: nothing was added, the page and why; another file can be chosen',
    async (mode) => {
      stream.final = {
        ...succeeded(mode),
        state: 'failed',
        result: undefined,
        error: {
          type: '/problems/content-invalid',
          title: 'x',
          status: 422,
          code: 'CONTENT_INVALID',
          errors: [
            { pointer: '/content/blocks', code: 'CHAPTER_CONTENT_EMPTY' },
            { pointer: '/file', code: 'HTML_TOO_LARGE', params: { source: '1/big.html', maxMegabytes: 1 } },
          ],
        },
      };
      const { user, dialog } = await openImport();
      const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
      await user.upload(input, new File(['PK'], 'kniha.zip', { type: 'application/zip' }));
      await user.click(within(dialog).getByRole('button', { name: t(`import.target.${mode}`) }));
      const alert = await focusedOutcome(dialog, { name: t('import.nothing.title') });
      expect(alert.textContent).toContain(t('import.nothing.target'));
      expect(alert.textContent).toContain(
        t('import.done.source', {
          text: t('import.skipped.HTML_TOO_LARGE', { maxMegabytes: 1 }),
          source: '1/big.html',
        }),
      );
      expect(alert.textContent).not.toContain(i18n.t('errors:CONTENT_INVALID'));
      await user.click(within(dialog).getByRole('button', { name: t('import.failed.again') }));
      expect(within(dialog).getByRole('button', { name: t(`import.target.${mode}`) })).toBeTruthy();
    },
  );

  it('#978: replace by pages without content: no empty list, a sentence that says so', async () => {
    stream.final = {
      ...succeeded('replace'),
      state: 'failed',
      result: undefined,
      error: {
        type: '/problems/content-invalid',
        title: 'x',
        status: 422,
        code: 'CONTENT_INVALID',
        errors: [{ pointer: '/content/blocks', code: 'CHAPTER_CONTENT_EMPTY' }],
      },
    };
    const { user, dialog } = await openImport();
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['PK'], 'kniha.zip', { type: 'application/zip' }));
    await user.click(within(dialog).getByRole('button', { name: t('import.target.replace') }));
    const alert = await focusedOutcome(dialog, { name: t('import.nothing.title') });
    expect(alert.textContent).toContain(t('import.nothing.empty'));
    expect(alert.textContent).not.toContain(t('import.nothing.target'));
    expect(within(alert).queryByRole('list')).toBeNull();
  });

  it('refused for a main area lost already: names the subchapter and the model and says what to do (#615)', async () => {
    const lost = {
      pointer: '/mainAreas/0',
      code: 'MAIN_AREA_MISSING',
      params: { place: 'subchapter', title: 'Mozkovna', modelName: 'Lebka' },
    };
    stream.final = {
      ...succeeded('append'),
      state: 'failed',
      result: undefined,
      error: { type: '/problems/content', title: 'x', status: 422, code: 'CONTENT_INVALID', errors: [lost] },
    };
    const { user, dialog } = await openImport();
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['PK'], 'kniha.zip', { type: 'application/zip' }));
    await user.click(within(dialog).getByRole('button', { name: t('import.target.append') }));
    const alert = await focusedOutcome(dialog, { name: t('import.target.failedTitle') });
    expect(alert.textContent).toContain(
      t('import.target.lostArea', { place: 'subchapter', title: 'Mozkovna', hasModel: 'yes', model: 'Lebka' }),
    );
    expect(alert.textContent).not.toContain(i18n.t('errors:CONTENT_INVALID'));
  });

  it('"Zobrazit v editoru": the editor reloads, the local draft of the old version is dropped, others are told', async () => {
    const { user, emit } = await importWithDraft();
    const done = await screen.findByRole('dialog', { name: t('import.done.title') });
    await user.click(within(done).getByRole('button', { name: t('import.target.show') }));
    await expectReloaded(emit);
  });

  it('the summary closed with its X: the same reload (MINOR-1)', async () => {
    const { user, emit } = await importWithDraft();
    const done = await screen.findByRole('dialog', { name: t('import.done.title') });
    await user.click(within(done).getByRole('button', { name: t('import.close') }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: t('import.done.title') })).toBeNull());
    await expectReloaded(emit);
    // The editor started again with a new button of the import: the keyboard is on it, not at the start of the page.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: t('import.open') })));
  });

  it('after a draft was stored here (CH-077): the same reload as before, with the keyboard on the import', async () => {
    stored = { ...stored, state: 'draft' };
    stream.final = succeeded('append');
    const user = userEvent.setup();
    render(remote(i18n, '/chapters/c1/edit'));
    await screen.findByRole('heading', { level: 1, name: t('editor.title.edit') });
    await waitFor(() => expect(editor.props).toBeDefined());
    await areasRead();
    await user.click(screen.getByRole('button', { name: t('editor.actions.saveDraft') }));
    await screen.findByRole('button', { name: t('editor.actions.show') });
    await user.click(screen.getByRole('button', { name: t('import.open') }));
    const dialog = await screen.findByRole('dialog', { name: t('import.target.title') });
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['PK'], 'kniha.zip', { type: 'application/zip' }));
    stored = { ...stored, version: 4, content: { blocks: [h1('m1', 'Nová')] } };
    await user.click(within(dialog).getByRole('button', { name: t('import.target.append') }));
    const done = await screen.findByRole('dialog', { name: t('import.done.title') });
    await user.click(within(done).getByRole('button', { name: t('import.close') }));
    await waitFor(() => expect(editor.props!.initial).toEqual(stored['content']));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: t('import.open') })));
    expect(screen.queryByText(t('editor.reloaded.title'))).toBeNull();
  });

  it('the summary closed with Escape: the same reload (MINOR-1)', async () => {
    const { user, emit } = await importWithDraft('replace');
    await screen.findByRole('dialog', { name: t('import.done.title') });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: t('import.done.title') })).toBeNull());
    await expectReloaded(emit);
  });

  it('sent to the background: when the import finishes later, the editor reloads too (MINOR-1)', async () => {
    let finish!: () => void;
    stream.gate = new Promise<void>((resolve) => (finish = resolve));
    const { user, emit } = await importWithDraft();
    const running = await screen.findByRole('dialog', { name: t('import.progress.title') });
    await new Promise((resolve) => setTimeout(resolve, 550)); // past a double click
    await user.click(within(running).getByRole('button', { name: t('import.background.close') }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: t('import.progress.title') })).toBeNull());
    // Not yet: the editor keeps the teacher's text while the server works.
    expect(c1Draft()).toHaveLength(1);
    expect(emit).not.toHaveBeenCalledWith('content:changed', { kind: 'chapter', id: 'c1' });
    await act(async () => finish());
    await expectReloaded(emit);
  });

  it('finished in the background, it takes the keyboard from nothing that is in use', async () => {
    let finish!: () => void;
    stream.gate = new Promise<void>((resolve) => (finish = resolve));
    const { user, emit } = await importWithDraft();
    const running = await screen.findByRole('dialog', { name: t('import.progress.title') });
    await new Promise((resolve) => setTimeout(resolve, 550)); // past a double click
    await user.click(within(running).getByRole('button', { name: t('import.background.close') }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: t('import.progress.title') })).toBeNull());
    // Something outside the editor, which starts again, is in use (the header's search).
    const field = document.body.appendChild(document.createElement('input'));
    try {
      field.focus();
      await act(async () => finish());
      await expectReloaded(emit);
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(document.activeElement).toBe(field);
    } finally {
      field.remove();
    }
  });

  it('a read that failed after the import leaves no request for the keyboard behind', async () => {
    const client = testQueryClient();
    const { user } = await importWithDraft('append', succeeded('append'), client);
    const done = await screen.findByRole('dialog', { name: t('import.done.title') });
    reading.fails = true;
    await user.click(within(done).getByRole('button', { name: t('import.close') }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    // Much later the editor starts again for another reason: the keyboard is not sent to "Import".
    (document.activeElement as HTMLElement).blur();
    reading.fails = false;
    await act(() => client.refetchQueries());
    await waitFor(() => expect(editor.props!.initial).toEqual(stored['content']));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(document.activeElement).toBe(document.body);
  });

  it('sent to the background and then failed: nothing was written, so nothing reloads and the draft stays', async () => {
    let finish!: () => void;
    stream.gate = new Promise<void>((resolve) => (finish = resolve));
    const { user, emit } = await importWithDraft('append', {
      ...succeeded('append'),
      state: 'failed',
      result: undefined,
      error: { type: '/problems/stale-update', title: 'x', status: 409, code: 'VERSION_CONFLICT' },
    });
    const running = await screen.findByRole('dialog', { name: t('import.progress.title') });
    await new Promise((resolve) => setTimeout(resolve, 550)); // past a double click
    await user.click(within(running).getByRole('button', { name: t('import.background.close') }));
    await act(async () => finish());
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(c1Draft()).toHaveLength(1);
    expect(emit).not.toHaveBeenCalledWith('content:changed', { kind: 'chapter', id: 'c1' });
  });

  it('a failed import closed: nothing was written, so nothing reloads and the draft stays', async () => {
    const { user, dialog, emit } = await importWithDraft('append', {
      ...succeeded('append'),
      state: 'failed',
      result: undefined,
      error: { type: '/problems/stale-update', title: 'x', status: 409, code: 'VERSION_CONFLICT' },
    });
    await focusedOutcome(dialog, { name: t('import.target.failedTitle') });
    await user.click(within(dialog).getAllByRole('button', { name: t('import.close') })[0]!);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: t('import.target.title') })).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(c1Draft()).toHaveLength(1);
    expect(emit).not.toHaveBeenCalledWith('content:changed', { kind: 'chapter', id: 'c1' });
  });

  it('the gateway refuses the upload with 429 → "try again in a moment", not "this file cannot be imported"', async () => {
    upload.refuse = new ApiError({
      type: 'about:blank',
      title: 'Too Many Requests',
      status: 429,
      code: 'INTERNAL_ERROR',
    });
    const { user, dialog } = await openImport();
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['PK'], 'kniha.zip', { type: 'application/zip' }));
    await user.click(within(dialog).getByRole('button', { name: t('import.target.append') }));
    const alert = await focusedOutcome(dialog, { name: t('import.failed.busyTitle') });
    expect(alert.textContent).toContain(t('import.failed.busy'));
    expect(alert.textContent).not.toContain(t('import.failed.title'));
    expect(alert.textContent).not.toContain(t('import.failed.guide'));
  });

  it('flag off: no import action in the editor', async () => {
    flags.on = false;
    render(remote(i18n, '/chapters/c1/edit'));
    await screen.findByRole('heading', { level: 1, name: t('editor.title.edit') });
    expect(screen.queryByRole('button', { name: t('import.open') })).toBeNull();
  });
});
