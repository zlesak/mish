// @vitest-environment jsdom
import { act, cleanup, configure, fireEvent, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { UploadInterruptedError } from '@mish/api-client';
import type { Operation } from '@mish/api-client/operations';
import type { I18n } from '@mish/i18n';
import { showToast } from '@mish/ui/toast';
import { fakeAuth, tokensFor } from '../auth';
import { focusedOutcome } from '../focus';
import { currentLocation, loadI18n, remote } from '../render';

// The Moodle import in the chapters remote (M2-11, board KDoplnky "Import z Moodle"): the action next to "Vytvořit
// kapitolu" and in the empty state (flag `chapters.moodle-import`), the model first (D1), the ZIP, progress, the
// summary with readable reasons, the failure with the guide, and the editor opened with the draft.

const flags = vi.hoisted(() => ({ on: true }));
vi.mock('@mish/flags/web', () => ({ useFlag: () => flags.on }));
// #234: the toast entry is a light stand-in that loads the queue on the first toast; the notice is judged by the call.
vi.mock('@mish/ui/toast', async (importOriginal) => {
  const original = await importOriginal<typeof import('@mish/ui/toast')>();
  return { ...original, showToast: vi.fn() };
});

const upload = vi.hoisted(() => ({
  calls: [] as { into: unknown; fileName: string; key: string }[],
  answer: null as null | (() => Promise<unknown>),
  /** How much of the file is reported as sent. */
  percent: 100,
}));
vi.mock('../../src/import/startImport', () => ({
  IMPORT_URL: '/api/chapters/imports/moodle',
  startImport: vi.fn(
    async (args: { file: File; into: unknown; idempotencyKey: string; onProgress?: (p: number) => void }) => {
      upload.calls.push({ into: args.into, fileName: args.file.name, key: args.idempotencyKey });
      args.onProgress?.(upload.percent);
      return upload.answer!();
    },
  ),
}));

// #403: the new chapter's name is read after the summary is shown; a test can hold it back or refuse it.
const chapterName = { gate: null as null | Promise<void>, status: 200 };

const stream = vi.hoisted(() => ({
  final: null as unknown,
  hang: false,
  gate: null as null | Promise<void>,
  step: 'ARCHIVE',
}));
vi.mock('@mish/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/api-client')>()),
  followOperation: vi.fn(async (_id: string, options: { onOperation: (o: unknown) => void }) => {
    options.onOperation({
      ...(stream.final as object),
      state: 'running',
      progress: { percent: 50, step: stream.step },
    });
    if (stream.gate) await stream.gate; // processing until the test opens the gate
    if (stream.hang) return new Promise(() => undefined); // still processing: the dialog stays on the progress
    await Promise.resolve();
    options.onOperation(stream.final);
    return { reason: 'finished', operation: stream.final };
  }),
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const MODELS = { total: 1, page: 0, elements: [{ id: 'm-1', name: 'Mozek' }] };

let i18n: I18n;
beforeAll(async () => {
  i18n = await loadI18n();
  // The dialogs are lazy chunks; loaded here once, so the tests' waits measure the page, not the module import.
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/select-dialog')]);
  await import('../../src/import/ImportAction');
  await import('../../src/import/MoodleImportDialog');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes('/api/models')) return json(MODELS);
      if (/\/api\/chapters\/ch-new\/summary/.test(url)) {
        if (chapterName.gate) await chapterName.gate; // the name arrives when the test opens the gate
        return json({ id: 'ch-new', name: 'Koncový mozek' }, chapterName.status);
      }
      return json({ total: 0, page: 0, elements: [] });
    }),
  );
});
beforeEach(async () => {
  flags.on = true;
  upload.calls = [];
  upload.percent = 100;
  stream.hang = false;
  stream.gate = null;
  stream.step = 'ARCHIVE';
  chapterName.gate = null;
  chapterName.status = 200;
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
});
afterEach(() => cleanup());

const tx = (key: string, values: Record<string, unknown> = {}) => i18n.t(`chapters:import.${key}`, values);
const queued = (): Operation => ({
  id: 'op-1',
  kind: 'chapter-import-moodle',
  state: 'queued',
  created: '2026-11-30T10:00:00Z',
});

async function openDialog() {
  render(remote(i18n, '/chapters'));
  await screen.findByRole('heading', { level: 2, name: i18n.t('chapters:list.empty.title') });
  const buttons = screen.getAllByRole('button', { name: tx('open') });
  // In the empty state and next to the h1, as "Vytvořit kapitolu" (M2-8 hand-off).
  expect(buttons).toHaveLength(2);
  await userEvent.click(buttons[0]!);
  return screen.findByRole('dialog', { name: tx('title') });
}

async function chooseModelAndFile(dialog: HTMLElement, fileName = 'kniha.zip') {
  const user = userEvent.setup();
  const importButton = within(dialog).getByRole('button', { name: tx('start') });
  expect(importButton.getAttribute('disabled') ?? importButton.getAttribute('aria-disabled')).not.toBeNull();
  await user.click(within(dialog).getByRole('button', { name: tx('model.choose') }));
  const picker = await screen.findByRole('dialog', { name: i18n.t('chapters:editor.picker.titleMain') });
  await user.click(await within(picker).findByRole('button', { name: 'Mozek' }));
  await user.click(within(picker).getByRole('button', { name: i18n.t('chapters:editor.picker.confirm') }));
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: i18n.t('chapters:editor.picker.titleMain') })).toBeNull(),
  );
  expect(within(dialog).getByText('Mozek')).toBeTruthy();
  const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
  await user.upload(input, new File(['PK'], fileName, { type: 'application/zip' }));
  return user;
}

/** The footer ignores a pointer for this long after the start: the second click of a double click. */
const pastDoubleClick = () => new Promise((resolve) => setTimeout(resolve, 550));
/** The element behind the dialog: a press on it dismisses the modal. */
/** Around the dialog: the box for its keys, the window, and the backdrop. */
const backdrop = (dialog: HTMLElement) => dialog.parentElement!.parentElement!.parentElement!;
const succeededNew = () => ({
  ...queued(),
  state: 'succeeded',
  resource: { type: 'chapter', id: 'ch-new', location: '/api/chapters/ch-new' },
  result: { chapterId: 'ch-new', subchapters: 1, images: 0, skipped: [] },
});

// The first render and the first open dialogs (React Aria, jsdom) are cold code: hundreds of ms on a fast machine,
// seconds on a 2-core CI runner. Done once here (own hook timeout 60 s), so the first test's timeout measures the page.
beforeAll(async () => {
  // Waits here may take seconds on a cold CI runner; the warm-up asserts nothing about speed.
  const previous = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: 30_000 });
  try {
    flags.on = true;
    await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
    const dialog = await openDialog();
    await userEvent.click(within(dialog).getByRole('button', { name: tx('model.choose') }));
    await screen.findByRole('dialog', { name: i18n.t('chapters:editor.picker.titleMain') });
    cleanup();
  } finally {
    configure({ asyncUtilTimeout: previous });
  }
}, 60_000);

describe('the Moodle import from the chapter listing', () => {
  it('CH-075: the model picker of a new chapter offers the teacher’s own drafts too', async () => {
    await chooseModelAndFile(await openDialog());
    const drafts = vi
      .mocked(fetch)
      .mock.calls.map(([input]) => new URL(String(input instanceof Request ? input.url : input), 'https://app'))
      .filter((url) => url.pathname === '/api/models' && url.searchParams.get('state') === 'draft');
    expect(drafts.map((url) => url.searchParams.get('ownerId'))).toContain('alice-sub');
  });

  it('flag off: no Importovat z Moodle, the empty state keeps its editor-only text', async () => {
    flags.on = false;
    render(remote(i18n, '/chapters'));
    await screen.findByRole('heading', { level: 2, name: i18n.t('chapters:list.empty.title') });
    expect(screen.queryByRole('button', { name: tx('open') })).toBeNull();
    expect(screen.getByText(i18n.t('chapters:list.empty.teacher'))).toBeTruthy();
  });

  it('model first (D1), then the ZIP; success shows the summary with readable reasons and opens the editor', async () => {
    upload.answer = async () => queued();
    stream.final = {
      ...queued(),
      state: 'succeeded',
      resource: { type: 'chapter', id: 'ch-new', location: '/api/chapters/ch-new' },
      result: {
        chapterId: 'ch-new',
        subchapters: 7,
        images: 16,
        skipped: [
          { code: 'UNSUPPORTED_ELEMENT', source: '2/index.html', params: { element: 'h5p', src: 'https://m/h5p' } },
          { code: 'ARCHIVE_LINK', source: '3/index.html', params: { count: 2 } },
          { code: 'SVG_SANITIZED', source: '1/a.svg' },
          { code: 'SOMETHING_NEW' },
        ],
      },
    };
    let nameArrives!: () => void;
    chapterName.gate = new Promise<void>((resolve) => (nameArrives = resolve));
    const dialog = await openDialog();
    expect(screen.getByText(i18n.t('chapters:list.empty.teacherImport'))).toBeTruthy();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    const done = await screen.findByRole('dialog', { name: tx('done.titleWarnings') });
    expect(upload.calls).toEqual([
      { into: { mainModelId: 'm-1' }, fileName: 'kniha.zip', key: expect.stringMatching(/.{8,}/) },
    ]);
    // #403: the summary (with "Nepřevedeno" too) takes the focus and is read once.
    await focusedOutcome(done, { text: tx('done.skipped', { count: 3 }) });
    // The keyboard user moves on before the chapter's name arrives; the name does not pull the focus back.
    const open = within(done).getByRole('button', { name: tx('done.openEditor') });
    open.focus();
    nameArrives();
    await waitFor(() => expect(done.textContent).toContain(tx('done.name', { name: 'Koncový mozek' })));
    expect(document.activeElement).toBe(open);
    expect(done.textContent).toContain(tx('done.created', { subchapters: 7, images: 16 }));
    // SVG_SANITIZED is converted (cleaned), so 3 items are "not converted"; texts from the catalogue, no raw ICU.
    expect(within(done).getByText(tx('done.skipped', { count: 3 }))).toBeTruthy();
    const items = within(done)
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(items).toEqual([
      tx('done.source', {
        text: tx('skipped.UNSUPPORTED_ELEMENT', { element: 'h5p', src: 'https://m/h5p', hasSrc: 'yes' }),
        source: '2/index.html',
      }),
      tx('done.source', { text: tx('skipped.ARCHIVE_LINK', { count: 2 }), source: '3/index.html' }),
      tx('skipped.other'),
    ]);
    expect(items.join(' ')).not.toMatch(/[{}]/);
    expect(done.textContent).toContain(tx('done.skippedHint'));
    await user.click(within(done).getByRole('button', { name: tx('done.openEditor') }));
    await waitFor(() => expect(currentLocation()).toBe('/chapters/ch-new/edit'));
  });

  it('#355: each phase has its own action buttons; neither the form\'s "Zrušit" nor the processing button turns into the summary\'s primary button', async () => {
    // Reusing the element changed its variant in place, and the Button's colour transition (150 ms) showed a quiet →
    // primary blend under the summary: axe measured 4.31:1 on "Otevřít v editoru" (e2e chapter-import, --repeat-each).
    // The e2e path is processing (quiet "Pokračovat na pozadí") → done (primary), so the processing phase is held open.
    upload.answer = async () => queued();
    let release!: () => void;
    stream.gate = new Promise<void>((resolve) => (release = resolve));
    stream.final = {
      ...queued(),
      state: 'succeeded',
      resource: { type: 'chapter', id: 'ch-new', location: '/api/chapters/ch-new' },
      result: { chapterId: 'ch-new', subchapters: 1, images: 0, skipped: [] },
    };
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    const cancel = within(dialog).getByRole('button', { name: tx('cancel') });
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    const background = await within(dialog).findByRole('button', { name: tx('background.close') });
    expect(background).not.toBe(cancel);
    background.focus();
    // #403: processing takes seconds in the app. Held longer than React Aria's own dialog refocus (useDialog re-focuses
    // a dialog that lost focus to <body> once, 500 ms after it opened) and past any pending FocusScope frame, so focus in
    // the summary is the dialog's own doing, not a leftover timer's (the flaky CI failures of #400 and #402).
    await new Promise((resolve) => setTimeout(resolve, 600));
    release();
    const done = await screen.findByRole('dialog', { name: tx('done.title') });
    const open = within(done).getByRole('button', { name: tx('done.openEditor') });
    expect(open).not.toBe(background);
    expect(background.isConnected).toBe(false);
    expect(cancel.isConnected).toBe(false);
    // The focused processing button is gone; the keyboard goes to the summary (read first, "Otevřít v editoru" one Tab
    // away), not to <body> and not to a button whose meaning changed under it.
    await focusedOutcome(done, { text: tx('done.converted') });
  });

  it('#403: a failure after processing takes the focus from the removed processing button; read once, not also live', async () => {
    upload.answer = async () => queued();
    let release!: () => void;
    stream.gate = new Promise<void>((resolve) => (release = resolve));
    stream.final = {
      ...queued(),
      state: 'failed',
      error: {
        type: '/problems/archive-rejected',
        title: 'x',
        status: 422,
        code: 'ARCHIVE_REJECTED',
        params: { reason: 'unsafePath', fileName: 'kniha.zip' },
      },
    };
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    const background = await within(dialog).findByRole('button', { name: tx('background.close') });
    background.focus();
    // As in #355: held past React Aria's 500 ms dialog refocus and any pending FocusScope frame.
    await new Promise((resolve) => setTimeout(resolve, 600));
    release();
    const notice = await focusedOutcome(dialog, { name: tx('failed.title') });
    expect(background.isConnected).toBe(false);
    expect(notice.textContent).toContain(tx('failed.guide'));
    expect(within(dialog).getByRole('button', { name: tx('failed.again') })).toBeTruthy();
  });

  it('a refused archive: Tento soubor neumíme importovat, the catalogue reason and the Moodle guide', async () => {
    upload.answer = async () => queued();
    stream.final = {
      ...queued(),
      state: 'failed',
      error: {
        type: '/problems/archive-rejected',
        title: 'x',
        status: 422,
        code: 'ARCHIVE_REJECTED',
        params: { reason: 'unsafePath', fileName: 'kniha.zip' },
      },
    };
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    const alert = await focusedOutcome(dialog, { name: tx('failed.title') });
    expect(alert.textContent).toContain(
      i18n.t('errors:ARCHIVE_REJECTED', { hasParams: 'yes', reason: 'unsafePath', fileName: 'kniha.zip' }),
    );
    expect(alert.textContent).toContain(tx('failed.guide'));
    await user.click(within(dialog).getByRole('button', { name: tx('failed.again') }));
    expect(within(dialog).getByRole('button', { name: tx('start') })).toBeTruthy();
  });

  it('#978: a new chapter with nothing to take over: no chapter, each page and why', async () => {
    upload.answer = async () => queued();
    stream.final = {
      ...queued(),
      state: 'failed',
      error: {
        type: '/problems/content-invalid',
        title: 'x',
        status: 422,
        code: 'CONTENT_INVALID',
        errors: [
          { pointer: '/content/blocks', code: 'CHAPTER_CONTENT_EMPTY' },
          { pointer: '/file', code: 'HTML_TOO_COMPLEX', params: { source: '1/a.html' } },
          { pointer: '/file', code: 'HTML_TOO_LARGE', params: { source: '2/b.html', maxMegabytes: 1 } },
        ],
      },
    };
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    const alert = await focusedOutcome(dialog, { name: tx('nothing.title') });
    expect(alert.textContent).toContain(tx('nothing.new'));
    expect(
      within(alert)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      tx('done.source', { text: tx('skipped.HTML_TOO_COMPLEX'), source: '1/a.html' }),
      tx('done.source', { text: tx('skipped.HTML_TOO_LARGE', { maxMegabytes: 1 }), source: '2/b.html' }),
    ]);
    expect(within(dialog).getByRole('button', { name: tx('failed.again') })).toBeTruthy();
  });

  it('an upload refused by the API (413) shows its catalogue text; a non-ZIP file is refused before upload', async () => {
    const { ApiError } = await import('@mish/api-client');
    upload.answer = async () => {
      throw new ApiError({ type: '/problems/file-too-large', title: 'x', status: 413, code: 'FILE_TOO_LARGE' });
    };
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog, 'kniha.pdf');
    expect(within(dialog).getByRole('alert').textContent).toBe(tx('file.notZip'));
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['PK'], 'kniha.zip', { type: 'application/zip' }));
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    const alert = await focusedOutcome(dialog, { name: tx('failed.title') });
    expect(alert.textContent).toContain(i18n.t('errors:FILE_TOO_LARGE', { hasParams: 'no' }).slice(0, 10));
    expect(alert.textContent).not.toContain(tx('failed.guide'));
  });

  it('#1039: a file that arrived empty, also on the second try: the reason says so', async () => {
    const { ApiError } = await import('@mish/api-client');
    upload.answer = async () => {
      throw new ApiError({
        type: '/problems/archive-rejected',
        title: 'x',
        status: 422,
        code: 'ARCHIVE_REJECTED',
        params: { reason: 'empty', fileName: 'kniha.zip' },
        errors: [{ pointer: '/file', code: 'FILE_EMPTY' }],
      });
    };
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    const alert = await focusedOutcome(dialog, { name: tx('failed.title') });
    expect(alert.textContent).toContain('Archiv nelze importovat: je prázdný.');
  });

  it('an empty file is said to be empty before the upload', async () => {
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File([], 'kniha.zip', { type: 'application/zip' }));
    expect(within(dialog).getByRole('alert').textContent).toBe(tx('file.empty'));
  });

  it('a session that ended: the message is about signing in, the file stays chosen and the same button works', async () => {
    const { ApiError } = await import('@mish/api-client');
    upload.answer = async () => {
      throw new ApiError({ type: '/problems/unauthorized', title: 'x', status: 401, code: 'UNAUTHENTICATED' });
    };
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(i18n.t('errors:UNAUTHENTICATED'));
    expect(within(dialog).queryByText(tx('failed.title'))).toBeNull();
    expect(within(dialog).getByText(tx('file.chosen', { name: 'kniha.zip' }))).toBeTruthy();
    upload.answer = async () => queued();
    stream.hang = true;
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    await waitFor(() => expect(upload.calls).toHaveLength(2));
    expect(upload.calls[1]!.fileName).toBe('kniha.zip');
    // The message of the earlier try is gone with the new one.
    expect(within(dialog).queryByText(i18n.t('errors:UNAUTHENTICATED'))).toBeNull();
  });

  it('a session that ended after an unanswered send: the result stays unknown, so no second chapter', async () => {
    const { ApiError } = await import('@mish/api-client');
    upload.answer = async () => {
      throw new UploadInterruptedError();
    };
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    await focusedOutcome(dialog, { name: tx('failed.unknownTitle') });
    upload.answer = async () => {
      throw new ApiError({ type: '/problems/unauthorized', title: 'x', status: 401, code: 'UNAUTHENTICATED' });
    };
    await pastDoubleClick();
    await user.click(within(dialog).getByRole('button', { name: tx('failed.retry') }));
    await waitFor(() => expect(upload.calls).toHaveLength(2));
    await focusedOutcome(dialog, { name: tx('failed.unknownTitle') });
    expect(within(dialog).queryByRole('button', { name: tx('start') })).toBeNull();
    expect(upload.calls[1]!.key).toBe(upload.calls[0]!.key);
  });

  it('#715: a reload during a running import asks; before the start it does not', async () => {
    const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    upload.answer = async () => queued();
    stream.hang = true;
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    expect(reloadAsks()).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    await within(dialog).findByRole('button', { name: tx('background.close') });
    expect(reloadAsks()).toBe(true);
    await pastDoubleClick();
    await user.click(within(dialog).getByRole('button', { name: tx('background.close') }));
    await waitFor(() => expect(reloadAsks()).toBe(false));
  });

  it('#715: an import that ends while the leave question is open shows its summary; the person stays', async () => {
    upload.answer = async () => queued();
    let release!: () => void;
    stream.gate = new Promise<void>((resolve) => (release = resolve));
    stream.final = succeededNew();
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    await within(dialog).findByRole('button', { name: tx('background.close') });
    // A way out that the modal dialog does not cover, as Back.
    const link = Object.assign(document.createElement('a'), { href: '/models' });
    document.body.append(link);
    fireEvent.click(link);
    link.remove();
    await screen.findByRole('alertdialog', { name: tx('leave.title') });
    // As a browser, which gives no focus to what is behind a modal dialog (jsdom has no `inert`).
    const focus = HTMLElement.prototype.focus;
    const inert = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options) {
      const modal = document.querySelector('[role="alertdialog"]');
      if (!modal || modal.contains(this)) focus.call(this, options);
    });
    await act(async () => release());
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    // The keyboard goes to the summary, not to the page behind it.
    await focusedOutcome(await screen.findByRole('dialog', { name: tx('done.title') }));
    inert.mockRestore();
  });

  it('a page read in an uncertain encoding was converted: it is to be checked, not among what was not', async () => {
    upload.answer = async () => queued();
    const done = succeededNew();
    stream.final = {
      ...done,
      result: { ...done.result, skipped: [{ code: 'PAGE_ENCODING', source: '2/index.html' }] },
    };
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    const summary = await screen.findByRole('dialog', { name: tx('done.titleWarnings') });
    expect(within(summary).getByText(tx('done.check', { count: 1 }))).toBeTruthy();
    expect(within(summary).getByRole('listitem').textContent).toBe(
      tx('done.source', { text: tx('skipped.PAGE_ENCODING'), source: '2/index.html' }),
    );
    expect(summary.textContent).not.toContain(tx('done.skipped', { count: 1 }));
    expect(summary.textContent).not.toContain(tx('done.skippedHint'));
  });

  it('a left-out page is named by its title from the book, by its path only without one', async () => {
    upload.answer = async () => queued();
    const done = succeededNew();
    stream.final = {
      ...done,
      result: {
        ...done.result,
        skipped: [
          { code: 'HTML_TOO_COMPLEX', source: '1/index.html', params: { title: 'Mozkovna' } },
          { code: 'HTML_TOO_COMPLEX', source: '2/index.html' },
        ],
      },
    };
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    const summary = await screen.findByRole('dialog', { name: tx('done.titleWarnings') });
    expect(
      within(summary)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      tx('done.source', { text: tx('skipped.HTML_TOO_COMPLEX'), source: 'Mozkovna' }),
      tx('done.source', { text: tx('skipped.HTML_TOO_COMPLEX'), source: '2/index.html' }),
    ]);
  });

  it('left out without a marked block in the text: no word about marked blocks', async () => {
    upload.answer = async () => queued();
    const done = succeededNew();
    stream.final = {
      ...done,
      result: { ...done.result, skipped: [{ code: 'MISSING_IMAGE', source: 'a.png' }] },
    };
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    const summary = await screen.findByRole('dialog', { name: tx('done.titleWarnings') });
    expect(within(summary).getByText(tx('done.skipped', { count: 1 }))).toBeTruthy();
    expect(summary.textContent).not.toContain(tx('done.skippedHint'));
  });

  it('M3-3: closing the dialog while the server is processing says that the import continues in the background', async () => {
    upload.answer = async () => queued();
    stream.hang = true;
    vi.mocked(showToast).mockClear();
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    const background = await within(dialog).findByRole('button', { name: tx('background.close') });
    await pastDoubleClick();
    await user.click(background);
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: tx('background.title'), description: tx('background.text') }),
    );
  });

  it('M3-3: closing before the upload finishes shows no background notice (nothing runs on the server)', async () => {
    upload.answer = () => new Promise(() => undefined);
    upload.percent = 40;
    vi.mocked(showToast).mockClear();
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    const cancel = await within(dialog).findByRole('button', { name: tx('cancel') });
    await pastDoubleClick();
    await user.click(cancel);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(showToast).not.toHaveBeenCalled();
  });

  it('#524: one key per file, target and mode: kept after a lost answer, new after an answer or for another file', async () => {
    const lost = async () => {
      throw new UploadInterruptedError();
    };
    upload.answer = lost;
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    const chooseFile = (name: string) =>
      user.upload(
        dialog.querySelector('input[type="file"]') as HTMLInputElement,
        new File(['PK'], name, { type: 'application/zip', lastModified: 1 }),
      );
    const start = () => user.click(within(dialog).getByRole('button', { name: tx('start') }));
    const again = async () => user.click(await within(dialog).findByRole('button', { name: tx('failed.again') }));
    await chooseFile('kniha.zip');
    await start();
    await again();
    await chooseFile('kniha.zip'); // the same file chosen again
    await start();
    await again();
    expect(upload.calls[1]!.key).toBe(upload.calls[0]!.key);
    await chooseFile('jina.zip');
    await start();
    await again();
    expect(upload.calls[2]!.key).not.toBe(upload.calls[1]!.key);
    // Answered: the import was accepted and then failed. The same file chosen again is a new import.
    upload.answer = async () => queued();
    stream.final = { ...queued(), state: 'failed', error: { code: 'INTERNAL_ERROR' } };
    await chooseFile('jina.zip');
    await start();
    await again();
    expect(upload.calls[3]!.key).toBe(upload.calls[2]!.key);
    await chooseFile('jina.zip');
    await start();
    await again();
    expect(upload.calls[4]!.key).not.toBe(upload.calls[3]!.key);
  });

  it('#524: a file of the same name with another size or modified time is another import', async () => {
    upload.answer = async () => {
      throw new UploadInterruptedError();
    };
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    const attempt = async (content: string, lastModified: number) => {
      await user.upload(
        dialog.querySelector('input[type="file"]') as HTMLInputElement,
        new File([content], 'kniha.zip', { type: 'application/zip', lastModified }),
      );
      await user.click(within(dialog).getByRole('button', { name: tx('start') }));
      await user.click(await within(dialog).findByRole('button', { name: tx('failed.again') }));
    };
    await attempt('PK', 1);
    await attempt('PKPK', 1); // another size
    await attempt('PKPK', 2); // another modified time
    const keys = upload.calls.map((c) => c.key);
    expect(keys[1]).not.toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });
});

describe('#571: the import dialog does not hide that an import succeeded', () => {
  const startAnImport = async () => {
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    return { dialog, user };
  };

  it('the second click of a double click on the backdrop (the shorter dialog left it there) closes nothing', async () => {
    let answer!: (operation: Operation) => void;
    upload.answer = () => new Promise((resolve) => (answer = resolve));
    upload.percent = 40;
    stream.final = succeededNew();
    const { dialog, user } = await startAnImport();
    await user.click(backdrop(dialog));
    expect(screen.queryByRole('dialog')).not.toBeNull();
    // Nor does a later one: a running import is not cancelled from outside.
    await pastDoubleClick();
    await user.click(backdrop(dialog));
    expect(screen.queryByRole('dialog')).not.toBeNull();
    await act(async () => answer(queued()));
    expect(await screen.findByRole('dialog', { name: tx('done.title') })).toBeTruthy();
  });

  it('the second click on "Zrušit" (a short window keeps the footer in place) closes nothing', async () => {
    let answer!: (operation: Operation) => void;
    upload.answer = () => new Promise((resolve) => (answer = resolve));
    upload.percent = 40;
    stream.final = succeededNew();
    const { dialog, user } = await startAnImport();
    await user.click(within(dialog).getByRole('button', { name: tx('cancel') }));
    expect(screen.queryByRole('dialog')).not.toBeNull();
    await act(async () => answer(queued()));
    expect(await screen.findByRole('dialog', { name: tx('done.title') })).toBeTruthy();
  });

  it('a second click that finds "Zavřít a nechat běžet" (a quick upload) closes nothing', async () => {
    upload.answer = async () => queued();
    stream.hang = true;
    const { dialog, user } = await startAnImport();
    await user.click(await within(dialog).findByRole('button', { name: tx('background.close') }));
    expect(screen.queryByRole('dialog')).not.toBeNull();
  });

  it.each([
    ['Enter', '{Enter}'],
    ['the space bar', ' '],
  ])('%s on "Zrušit" cancels the upload at once', async (_name, key) => {
    upload.answer = () => new Promise(() => undefined);
    upload.percent = 40;
    const { dialog, user } = await startAnImport();
    within(dialog)
      .getByRole('button', { name: tx('cancel') })
      .focus();
    await user.keyboard(key);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('Escape cancels the upload at once', async () => {
    upload.answer = () => new Promise(() => undefined);
    upload.percent = 40;
    const { user } = await startAnImport();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('closed once the whole file is sent: the teacher is told that the result is not known', async () => {
    upload.answer = () => new Promise(() => undefined);
    vi.mocked(showToast).mockClear();
    const { dialog, user } = await startAnImport();
    await pastDoubleClick();
    await user.click(within(dialog).getByRole('button', { name: tx('cancel') }));
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: tx('failed.unknownTitle'), description: tx('background.sentText') }),
    );
  });

  const lostAnswers = async () => {
    const { ApiError } = await import('@mish/api-client');
    const answered = (status: number) =>
      new ApiError({ type: 'about:blank', title: 'x', status, code: 'INTERNAL_ERROR' });
    return [new UploadInterruptedError(), answered(408), answered(500), answered(504), new SyntaxError('cut off')];
  };

  it('a lost answer (no response, 408, 5xx, a broken body): not known; the retry repeats the same import', async () => {
    for (const lost of await lostAnswers()) {
      upload.calls = [];
      upload.answer = async () => {
        throw lost;
      };
      const { dialog, user } = await startAnImport();
      const notice = await focusedOutcome(dialog, { name: tx('failed.unknownTitle') });
      expect(notice.textContent).toContain(tx('failed.unknown'));
      expect(notice.textContent).not.toContain(tx('failed.title'));
      expect(notice.textContent).not.toContain(i18n.t('errors:INTERNAL_ERROR'));
      upload.answer = async () => queued();
      stream.final = succeededNew();
      await user.click(within(dialog).getByRole('button', { name: tx('failed.retry') }));
      expect(await screen.findByRole('dialog', { name: tx('done.title') })).toBeTruthy();
      expect(upload.calls).toHaveLength(2);
      expect(upload.calls[1]).toEqual(upload.calls[0]);
      cleanup();
    }
  }, 30_000);

  it('a refusal keeps its message and offers no retry of the same file', async () => {
    const { ApiError } = await import('@mish/api-client');
    upload.answer = async () => {
      throw new ApiError({ type: 'about:blank', title: 'x', status: 413, code: 'FILE_TOO_LARGE' });
    };
    const { dialog } = await startAnImport();
    const notice = await focusedOutcome(dialog, { name: tx('failed.title') });
    expect(notice.textContent).not.toContain(tx('failed.unknown'));
    expect(within(dialog).queryByRole('button', { name: tx('failed.retry') })).toBeNull();
  });

  it('a connection too slow for the upload is said so', async () => {
    const { ApiError } = await import('@mish/api-client');
    upload.answer = async () => {
      const errors = [{ pointer: '/file', code: 'UPLOAD_TOO_SLOW' }];
      throw new ApiError({ type: 'about:blank', title: 'x', status: 400, code: 'REQUEST_INVALID', errors });
    };
    const { dialog } = await startAnImport();
    const notice = await focusedOutcome(dialog, { name: tx('failed.slowTitle') });
    expect(notice.textContent).toContain(tx('failed.slow'));
    expect(within(dialog).queryByRole('button', { name: tx('failed.retry') })).toBeNull();
  });

  const running = (dialog: HTMLElement) => within(dialog).getByRole('group', { name: tx('progress.label') });
  const cutOff = async () => {
    throw new UploadInterruptedError();
  };
  const refusal = async (status: number, code: string) => {
    const { ApiError } = await import('@mish/api-client');
    return async () => {
      throw new ApiError({ type: 'about:blank', title: 'x', status, code });
    };
  };
  const retry = (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) =>
    user.click(within(dialog).getByRole('button', { name: tx('failed.retry') }));

  it('Enter, Enter does not cancel: the start moves the focus to the progress; Tab and Enter cancel', async () => {
    upload.answer = () => new Promise(() => undefined);
    upload.percent = 40;
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    within(dialog)
      .getByRole('button', { name: tx('start') })
      .focus();
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(running(dialog));
    await user.keyboard('{Enter} ');
    expect(screen.queryByRole('dialog')).not.toBeNull();
    await user.tab();
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: tx('cancel') }));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('the X cancels the upload at once', async () => {
    upload.answer = () => new Promise(() => undefined);
    upload.percent = 40;
    const { dialog, user } = await startAnImport();
    await user.click(within(dialog).getAllByRole('button', { name: tx('close') })[0]!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a screen reader click on "Zrušit" cancels the upload at once', async () => {
    upload.answer = () => new Promise(() => undefined);
    upload.percent = 40;
    const { dialog } = await startAnImport();
    // No pointer events and detail 0: what assistive technology sends.
    fireEvent.click(within(dialog).getByRole('button', { name: tx('cancel') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a click outside closes the form, and a failure after a moment; not the second click of a double click', async () => {
    const first = await openDialog();
    const user = userEvent.setup();
    await user.click(backdrop(first));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    cleanup();
    upload.answer = cutOff; // at once, as when offline
    const { dialog } = await startAnImport();
    await focusedOutcome(dialog, { name: tx('failed.unknownTitle') });
    await user.click(backdrop(dialog));
    expect(screen.queryByRole('dialog')).not.toBeNull();
    await pastDoubleClick();
    await user.click(backdrop(dialog));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a double click on "Zkusit znovu" is ignored like the first one', async () => {
    upload.answer = cutOff;
    upload.percent = 100;
    const { dialog, user } = await startAnImport();
    await within(dialog).findByRole('button', { name: tx('failed.retry') });
    await pastDoubleClick();
    upload.answer = () => new Promise(() => undefined);
    upload.percent = 40;
    await retry(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('cancel') }));
    await user.click(backdrop(dialog));
    expect(screen.queryByRole('dialog')).not.toBeNull();
  });

  it('cut off before the whole file was sent (also 408, 5xx): nothing was imported', async () => {
    upload.percent = 99;
    for (const lost of await lostAnswers()) {
      upload.answer = async () => {
        throw lost;
      };
      const { dialog } = await startAnImport();
      const notice = await focusedOutcome(dialog, { name: tx('failed.interruptedTitle') });
      expect(notice.textContent).toContain(tx('failed.interrupted'));
      expect(within(dialog).queryByRole('button', { name: tx('failed.retry') })).toBeNull();
      cleanup();
    }
  }, 30_000);

  it('"another file" pressed by keyboard: the keyboard is on the choice of the file', async () => {
    upload.answer = cutOff;
    upload.percent = 40;
    const { dialog, user } = await startAnImport();
    (await within(dialog).findByRole('button', { name: tx('failed.again') })).focus();
    await user.keyboard('{Enter}');
    const choose = within(dialog).getByRole('button', { name: tx('file.button') });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(choose);
  });

  it('once sent whole without a result, a later try that is cut or refused does not settle it', async () => {
    upload.answer = cutOff;
    const { dialog, user } = await startAnImport();
    await focusedOutcome(dialog, { name: tx('failed.unknownTitle') });
    for (const [percent, answer] of [
      [40, cutOff],
      [0, await refusal(429, 'RATE_LIMITED')],
      [100, await refusal(403, 'NOT_PERMITTED')],
    ] as const) {
      upload.percent = percent;
      upload.answer = answer;
      await retry(user, dialog);
      const notice = await focusedOutcome(dialog, { name: tx('failed.unknownTitle') });
      expect(notice.textContent).toContain(tx('failed.unknown'));
    }
    expect(upload.calls).toHaveLength(4);
    expect(new Set(upload.calls.map((c) => c.key)).size).toBe(1);
  });

  it('another file is another import: cut off early, nothing was imported', async () => {
    upload.answer = cutOff;
    const { dialog, user } = await startAnImport();
    await user.click(await within(dialog).findByRole('button', { name: tx('failed.again') }));
    await user.upload(
      dialog.querySelector('input[type="file"]') as HTMLInputElement,
      new File(['PK'], 'jina.zip', { type: 'application/zip' }),
    );
    upload.percent = 40;
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    await focusedOutcome(dialog, { name: tx('failed.interruptedTitle') });
  });

  it('a refusal of a file sent whole is a result: a later cut off try imported nothing', async () => {
    upload.answer = await refusal(413, 'FILE_TOO_LARGE');
    const { dialog, user } = await startAnImport();
    await user.click(await within(dialog).findByRole('button', { name: tx('failed.again') }));
    await user.upload(
      dialog.querySelector('input[type="file"]') as HTMLInputElement,
      new File(['PK'], 'kniha.zip', { type: 'application/zip' }),
    );
    upload.answer = cutOff;
    upload.percent = 40;
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    await focusedOutcome(dialog, { name: tx('failed.interruptedTitle') });
  });
});

describe('#601: what a screen reader gets from the import dialog', () => {
  const startAnImport = async () => {
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    return dialog;
  };
  const description = (outcome: HTMLElement) =>
    document.getElementById(outcome.getAttribute('aria-describedby') ?? '')?.textContent ?? '';
  /** A missing name leaves two spaces, empty quotes or a placeholder. */
  const gap = / {2}|„“|“”|[{}]/;

  it.each([
    ['is still on the way', 200],
    ['is refused', 500],
  ])('the summary takes the focus with a whole sentence while the name %s', async (_case, status) => {
    upload.answer = async () => queued();
    stream.final = succeededNew();
    let nameArrives!: () => void;
    chapterName.gate = new Promise<void>((resolve) => (nameArrives = resolve));
    chapterName.status = status;
    await startAnImport();
    const done = await screen.findByRole('dialog', { name: tx('done.title') });
    const outcome = await focusedOutcome(done);
    expect(description(outcome)).not.toMatch(gap);
    expect(description(outcome)).toContain(tx('done.created', { subchapters: 1, images: 0 }));
    await act(async () => {
      nameArrives();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    const named = tx('done.name', { name: 'Koncový mozek' });
    if (status === 200) await waitFor(() => expect(description(outcome)).toContain(named));
    else expect(description(outcome)).not.toContain('Koncový mozek');
    expect(description(outcome)).not.toMatch(gap);
    expect(document.activeElement).toBe(outcome);
  });

  it('the live regions of a running import have no aria-busy around them', async () => {
    let answer!: (operation: Operation) => void;
    upload.answer = () => new Promise((resolve) => (answer = resolve));
    upload.percent = 40;
    stream.hang = true;
    const dialog = await startAnImport();
    const silenced = () => {
      const regions = within(dialog).getAllByRole('status');
      // The percent and the step.
      expect(regions).toHaveLength(2);
      return regions.filter((region) => region.closest('[aria-busy="true"]'));
    };
    expect(silenced()).toEqual([]);
    await act(async () => answer(queued()));
    await within(dialog).findByRole('button', { name: tx('background.close') });
    expect(silenced()).toEqual([]);
  });
});

describe('an import whose check waits for the antivirus (#723)', () => {
  it('says that it takes longer than usual', async () => {
    upload.answer = async () => queued();
    stream.hang = true;
    stream.step = 'VIRUS_SCAN_DELAYED';
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    expect(await within(dialog).findByText(tx('progress.VIRUS_SCAN_DELAYED'))).toBeTruthy();
  });
});
