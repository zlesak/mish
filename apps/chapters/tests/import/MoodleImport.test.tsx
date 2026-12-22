// @vitest-environment jsdom
import { cleanup, configure, getConfig, render, screen, waitFor, within } from '@testing-library/react';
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
}));
vi.mock('../../src/import/startImport', () => ({
  IMPORT_URL: '/api/chapters/imports/moodle',
  startImport: vi.fn(
    async (args: { file: File; into: unknown; idempotencyKey: string; onProgress?: (p: number) => void }) => {
      upload.calls.push({ into: args.into, fileName: args.file.name, key: args.idempotencyKey });
      args.onProgress?.(100);
      return upload.answer!();
    },
  ),
}));

// #403: the new chapter's name is read after the summary is shown; a test can hold it back.
const chapterName = { gate: null as null | Promise<void> };

const stream = vi.hoisted(() => ({ final: null as unknown, hang: false, gate: null as null | Promise<void> }));
vi.mock('@mish/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/api-client')>()),
  followOperation: vi.fn(async (_id: string, options: { onOperation: (o: unknown) => void }) => {
    options.onOperation({ ...(stream.final as object), state: 'running', progress: { percent: 50, step: 'ARCHIVE' } });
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
        return json({ id: 'ch-new', name: 'Koncový mozek' });
      }
      return json({ total: 0, page: 0, elements: [] });
    }),
  );
});
beforeEach(async () => {
  flags.on = true;
  upload.calls = [];
  stream.hang = false;
  stream.gate = null;
  chapterName.gate = null;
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
    await waitFor(() => expect(done.textContent).toContain('„Koncový mozek“'));
    expect(document.activeElement).toBe(open);
    expect(done.textContent).toContain(tx('done.created', { name: '„Koncový mozek“', subchapters: 7, images: 16 }));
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

  it('M3-3: closing the dialog while the server is processing says that the import continues in the background', async () => {
    upload.answer = async () => queued();
    stream.hang = true;
    vi.mocked(showToast).mockClear();
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    await user.click(await within(dialog).findByRole('button', { name: tx('background.close') }));
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: tx('background.title'), description: tx('background.text') }),
    );
  });

  it('M3-3: closing before the upload finishes shows no background notice (nothing runs on the server)', async () => {
    upload.answer = () => new Promise(() => undefined);
    vi.mocked(showToast).mockClear();
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    await user.click(await within(dialog).findByRole('button', { name: tx('cancel') }));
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

  it('M3-3: an interrupted upload says so, instead of the generic "something went wrong"', async () => {
    upload.answer = async () => {
      throw new UploadInterruptedError();
    };
    const dialog = await openDialog();
    const user = await chooseModelAndFile(dialog);
    await user.click(within(dialog).getByRole('button', { name: tx('start') }));
    const alert = await focusedOutcome(dialog, { name: tx('failed.interruptedTitle') });
    expect(alert.textContent).toContain(tx('failed.interrupted'));
    expect(alert.textContent).not.toContain(i18n.t('errors:INTERNAL_ERROR'));
  });
});
