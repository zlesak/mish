// @vitest-environment jsdom
// #719: the chapter of a quiz is chosen from all chapters, by name over the server's search; a part shown says so.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { CHAPTERS, chapterSummary, json, listChapters } from '../chapterApi';
import { loadI18n, remote } from '../render';

let chapterId: string | null = null;
let chapterName: string | undefined;
let listStatus = 200;
/** What the server answers a save with; null = it stores it. */
let refusal: Record<string, unknown> | null = null;
const listed: URL[] = [];
/** How many chapters there are. */
let total = 304;
/** When set, the list of chapters waits for it. */
let gate: Promise<void> | null = null;
const writes: Record<string, unknown>[] = [];
const quiz = () => ({
  id: 'q1',
  name: 'Kosti stehna',
  description: 'Popis',
  chapterId,
  ...(chapterName ? { chapterName } : {}),
  timeLimit: 0,
  maxAttempts: null,
  showCorrectAnswers: false,
  state: 'draft',
  version: 3,
  ownerId: 'alice-sub',
  questions: [
    {
      questionId: 'k1',
      type: 'OPEN_TEXT',
      questionText: 'Jak?',
      points: 3,
      key: { type: 'OPEN_TEXT', acceptableAnswers: ['tak'], exactMatch: false },
    },
  ],
  issues: [],
});
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  if (init?.method === 'PUT') {
    writes.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    if (refusal) return json(refusal, 422);
    return json({ ...quiz(), version: 4 });
  }
  if (url.pathname === '/api/quizzes/q1/with-answers') return json(quiz());
  if (url.pathname === '/api/chapters') {
    listed.push(url);
    if (gate) await gate;
    return listStatus === 200
      ? listChapters(url, CHAPTERS.slice(0, total))
      : json({ status: 503, code: 'SERVICE_UNAVAILABLE' }, listStatus);
  }
  // The caller's own chapters say so (`myRight`), as the server's summary does; `cizi` is somebody else's.
  if (url.pathname === '/api/chapters/cizi/summary') return json({ id: 'cizi', name: 'Cizí kapitola', myRight: null });
  const summary = chapterSummary(url);
  return summary.ok ? json({ ...((await summary.json()) as object), myRight: 'owner' }) : summary;
});

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-editor:${key}`, options);
const part = (shown: number, total: number) => i18n.t('common:partial.chapters', { shown, total });

beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'Alice')).restore();
  i18n = await loadI18n();
  await Promise.all([import('../../src/editor/QuizEditorPage'), import('@mish/ui/select-dialog')]);
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
beforeEach(() => {
  chapterId = null;
  chapterName = undefined;
  listStatus = 200;
  total = 304;
  gate = null;
  writes.length = 0;
  refusal = null;
  listed.length = 0;
});
afterEach(() => cleanup());

const trigger = () => screen.findByRole('button', { name: new RegExp(`^${t('basics.chapter')}`) }, { timeout: 30_000 });
async function open() {
  const user = userEvent.setup();
  render(remote(i18n, '/quizzes/q1/edit'));
  await user.click(await trigger());
  const dialog = await screen.findByRole('dialog', { name: t('chapterPicker.title') }, { timeout: 15_000 });
  return { user, dialog: within(dialog) };
}
const option = (dialog: ReturnType<typeof within>, name: string) => dialog.findByRole('button', { name });

describe('#719 the chapter of a quiz', () => {
  it('says which part of 304 is shown, finds a chapter beyond it by name and saves it', async () => {
    const { user, dialog } = await open();
    await option(dialog, 'Kapitola 001');
    expect(dialog.queryByRole('button', { name: 'Kapitola 304' })).toBeNull();
    const note = await dialog.findByText(part(50, 304));
    expect(note.closest('[role="status"]')).toBeTruthy();
    await user.type(dialog.getByRole('searchbox', { name: t('chapterPicker.search') }), '304');
    await user.click(await option(dialog, 'Kapitola 304'));
    await waitFor(() => expect(dialog.queryByText(part(50, 304))).toBeNull());
    await user.click(dialog.getByRole('button', { name: t('chapterPicker.confirm') }));
    await waitFor(async () => expect((await trigger()).textContent).toContain('Kapitola 304'));
    await user.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    await waitFor(() => expect(writes.at(-1)?.['chapterId']).toBe('c304'));
  });

  it('keeps the linked chapter outside the part chosen and visible; "Bez kapitoly" unlinks', async () => {
    chapterId = 'c300';
    chapterName = 'Kapitola 300';
    const { user, dialog } = await open();
    expect((await option(dialog, 'Kapitola 300')).getAttribute('aria-pressed')).toBe('true');
    await user.click(dialog.getByRole('button', { name: t('basics.chapterNone') }));
    await user.click(dialog.getByRole('button', { name: t('chapterPicker.confirm') }));
    await waitFor(async () => expect((await trigger()).textContent).toContain(t('basics.chapterNone')));
    await user.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    await waitFor(() => expect(writes.at(-1)?.['chapterId']).toBeNull());
  });

  it('a chapter that cannot be read is kept, shown by its id', async () => {
    chapterId = 'gone';
    const { dialog } = await open();
    expect((await option(dialog, 'gone')).getAttribute('aria-pressed')).toBe('true');
  });

  it('while the chapters load it says so, not that there are none', async () => {
    let release = () => undefined as void;
    gate = new Promise((resolve) => (release = resolve));
    const { dialog } = await open();
    expect(dialog.getByRole('status').textContent).toBe(t('chapterPicker.loading'));
    expect(dialog.queryByText(t('chapterPicker.empty.title'))).toBeNull();
    release();
    await option(dialog, 'Kapitola 001');
  });

  it('a failed search says so', async () => {
    const { user, dialog } = await open();
    await option(dialog, 'Kapitola 001');
    listStatus = 503;
    await user.type(dialog.getByRole('searchbox', { name: t('chapterPicker.search') }), 'x');
    expect(await dialog.findByRole('heading', { name: t('chapterPicker.error') }, { timeout: 10_000 })).toBeTruthy();
    expect(dialog.getByRole('status').textContent).toBe(t('chapterPicker.error'));
  });

  it('a failed list keeps "Bez kapitoly" and the linked chapter, and says it failed', async () => {
    chapterId = 'c300';
    chapterName = 'Kapitola 300';
    listStatus = 403;
    const { user, dialog } = await open();
    await waitFor(() => expect(dialog.getByRole('status').textContent).toBe(t('chapterPicker.error')), {
      timeout: 10_000,
    });
    expect((await option(dialog, 'Kapitola 300')).getAttribute('aria-pressed')).toBe('true');
    await user.click(dialog.getByRole('button', { name: t('basics.chapterNone') }));
    await user.click(dialog.getByRole('button', { name: t('chapterPicker.confirm') }));
    await waitFor(async () => expect((await trigger()).textContent).toContain(t('basics.chapterNone')));
  });

  it('no note when the linked chapter added on top makes all of them shown', async () => {
    total = 51;
    chapterId = 'c51';
    chapterName = 'Kapitola 051';
    const { dialog } = await open();
    await option(dialog, 'Kapitola 001');
    await option(dialog, 'Kapitola 051');
    await waitFor(() => expect(dialog.getByRole('status').textContent).toBe(t('chapterPicker.count', { count: 51 })));
    expect(dialog.queryByText(part(50, 51))).toBeNull();
  });

  it.each([51, 60])('a joined foreign chapter is not counted into the %i the caller may join', async (all) => {
    total = all;
    chapterId = 'cizi';
    chapterName = 'Cizí kapitola';
    const { dialog } = await open();
    await option(dialog, 'Cizí kapitola');
    expect(await dialog.findByText(part(50, all))).toBeTruthy();
  });
});

describe('#994 the chapters offered', () => {
  it('each stands with its owner and the day of its last change', async () => {
    const { dialog } = await open();
    const item = await option(dialog, 'Kapitola 001');
    const described = document.getElementById(item.getAttribute('aria-describedby') ?? '')?.textContent;
    expect(described).toContain('Alice');
    expect(described).toContain('2026');
  });
});

describe('QZ-091 the chapters a quiz may be joined to', () => {
  it('only those are asked for, with a sentence why', async () => {
    const { dialog } = await open();
    await option(dialog, 'Kapitola 001');
    expect(dialog.getByText(t('chapterPicker.onlyOwn'))).toBeTruthy();
    // The picker's own read; the editor's read of names is not narrowed.
    expect(listed.some((url) => url.searchParams.get('shareable') === 'true')).toBe(true);
  });

  it('the joined chapter of somebody else keeps its name and stays on offer after another was chosen', async () => {
    chapterId = 'cizi';
    chapterName = 'Cizí kapitola';
    const { user, dialog } = await open();
    expect((await option(dialog, 'Cizí kapitola')).getAttribute('aria-pressed')).toBe('true');
    await user.click(await option(dialog, 'Kapitola 002'));
    await user.click(dialog.getByRole('button', { name: t('chapterPicker.confirm') }));
    await waitFor(async () => expect((await trigger()).textContent).toContain('Kapitola 002'));
    await user.click(await trigger());
    const again = within(await screen.findByRole('dialog', { name: t('chapterPicker.title') }));
    await user.click(await option(again, 'Cizí kapitola'));
    await user.click(again.getByRole('button', { name: t('chapterPicker.confirm') }));
    await waitFor(async () => expect((await trigger()).textContent).toContain('Cizí kapitola'));
  });

  it('a refused save says why at the chapter and keeps what was written', async () => {
    refusal = {
      type: 'about:blank',
      title: 'x',
      status: 422,
      code: 'VALIDATION_FAILED',
      errors: [{ pointer: '/chapterId', code: 'CHAPTER_NOT_SHARED' }],
    };
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1/edit'));
    await trigger();
    const name = screen.getByRole<HTMLInputElement>('textbox', { name: new RegExp(t('basics.name')) });
    await user.clear(name);
    await user.type(name, 'Nový název');
    await user.click(screen.getByRole('button', { name: t('bar.saveDraft') }));
    expect((await screen.findAllByText(t('findings.CHAPTER_NOT_SHARED'))).length).toBeGreaterThan(0);
    expect(name.value).toBe('Nový název');
  });
});
