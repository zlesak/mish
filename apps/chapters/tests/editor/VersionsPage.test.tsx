// @vitest-environment jsdom
// CH-081, CH-082: the page with the versions of a chapter: its address, the list with names, the comparison in one
// text and the way back to the editor, which stays mounted under the page.
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, goTo, loadI18n, remote } from '../render';

vi.mock('../../src/editor/content', async () => {
  const { useState } = await import('react');
  return {
    // Holds what is typed, as the real editor does: it is lost if the editor is unmounted.
    ContentEditor: () => {
      const [text, setText] = useState('');
      return <textarea aria-label="obsah" value={text} onChange={(event) => setText(event.target.value)} />;
    },
  };
});

const p = (id: string, text: string) => ({ id, type: 'paragraph', data: { text } });
const h = (id: string, text: string) => ({ id, type: 'header', data: { level: 1, text } });
const alice = { id: 'alice-sub', name: 'Alice Nováková' };

const older = {
  version: 2,
  name: 'Stehenní kost (dřív)',
  label: null as string | null,
  savedAt: '2026-12-10T09:30:00Z',
  savedBy: alice,
  changes: null as unknown,
  description: null,
  mainModelId: 'm1',
  subchapterModels: [],
  mainAreas: [],
  content: {
    blocks: [
      h('s1', 'Hlavice'),
      p('a', 'Hlavice je kulatá a hladká.'),
      p('b', 'Beze změny jedna.'),
      p('c', 'Beze změny dvě.'),
      p('d', 'Tento odstavec zmizí.'),
      p('r', 'Úplně jiná stará věta o krčku.'),
    ],
  },
};
const newerContent = {
  blocks: [
    h('s1', 'Hlavice'),
    p('a', 'Hlavice je kulatá a lesklá.'),
    p('b', 'Beze změny jedna.'),
    p('c', 'Beze změny dvě.'),
    p('r', 'Zcela nový text říká něco dalšího dnes.'),
    p('n', 'Tento odstavec přibyl.'),
  ],
};
const chapter = {
  id: 'c1',
  name: 'Stehenní kost',
  description: null,
  version: 3,
  state: 'draft',
  ownerId: 'alice-sub',
  mainModelId: 'm1',
  modelIds: ['m1'],
  subchapterModels: [],
  mainAreas: [],
  content: newerContent,
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = (status: number, code: string, extra: object = {}) =>
  json({ type: 'about:blank', title: code, status, code, ...extra }, status);

const summary = (v: typeof older) => ({
  version: v.version,
  name: v.name,
  label: v.label,
  savedAt: v.savedAt,
  savedBy: v.savedBy,
  changes: v.changes,
});
let history: (typeof older)[];
let current: ReturnType<typeof summary>;
let listStatus: number;
let labelLimit: boolean;
const calls: { method: string; path: string; body: unknown }[] = [];
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
  calls.push({ method, path: url.pathname, body });
  const label = /\/versions\/(\d+)\/label$/.exec(url.pathname);
  if (label && method === 'PUT') {
    if (labelLimit)
      return problem(422, 'VALIDATION_FAILED', {
        errors: [{ code: 'VERSION_LABEL_LIMIT_REACHED', params: { maxNamedVersions: 10 } }],
      });
    const number = Number(label[1]);
    const name = (body as { label: string | null }).label;
    if (number === current.version) current = { ...current, label: name };
    else history = history.map((v) => (v.version === number ? { ...v, label: name } : v));
    return json(number === current.version ? current : summary(history.find((v) => v.version === number)!));
  }
  if (url.pathname === '/api/chapters/c1/versions') {
    if (listStatus !== 200) return problem(listStatus, 'INTERNAL_ERROR');
    return json({ total: history.length, page: 0, elements: history.map(summary), current });
  }
  const one = /\/versions\/(\d+)$/.exec(url.pathname);
  if (one) {
    const found = history.find((v) => v.version === Number(one[1]));
    return found ? json(found) : problem(404, 'NOT_FOUND');
  }
  if (url.pathname === '/api/chapters/c1') return json(chapter);
  if (url.pathname === '/api/models/batch')
    return json([{ id: 'm1', name: 'Femur', state: 'published', model: { id: 'f' }, otherTextures: [] }]);
  if (url.pathname === '/api/quizzes') return json({ elements: [], total: 0, page: 0 });
  return json([]);
});

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`chapters:editor.history.${key}`, options);
const ta = (key: string) => i18n.t(`chapters:editor.actions.${key}`);

beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
  await import('../../src/editor/ChapterEditorPage');
  await import('../../src/editor/VersionsPage');
  await import('@mish/ui/dialog');
  await import('@mish/ui/select');
}, 60_000);
beforeEach(() => {
  history = [older];
  current = {
    version: 3,
    name: chapter.name,
    label: null,
    savedAt: '2026-12-20T10:00:00Z',
    savedBy: alice,
    changes: { changes: 3, subchapters: 1, wordsAdded: 12, wordsRemoved: 9, wordsApproximate: true },
  };
  listStatus = 200;
  labelLimit = false;
  calls.length = 0;
});
afterEach(() => cleanup());

const open = (address = '/chapters/c1/edit/versions') => render(remote(i18n, address));
const list = () => screen.findByRole('list', { name: t('list') });
const comparison = async () => screen.findByRole('region', { name: t('compareTitle') });

describe('CH-081: the page with the versions', () => {
  it('has its own h1 and lists the current state and the earlier versions, with how much changed', async () => {
    open();
    expect(await screen.findByRole('heading', { level: 1, name: t('title') })).toBeTruthy();
    const items = within(await list()).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]!.textContent).toContain(t('current'));
    expect(items[0]!.textContent).toContain('Alice Nováková');
    // approximate numbers are said to be
    expect(items[0]!.textContent).toContain(t('approximate', { text: '' }).trim());
    // nothing is said about a save that has no numbers
    expect(items[1]!.textContent).not.toContain('+');
    expect(screen.getByText(t('note'))).toBeTruthy();
  });

  it('compares the previous version with the current one by default, in one text', async () => {
    open();
    const region = await comparison();
    // a changed word: old struck out, new inserted, each also said
    const marked = (tag: string) => [...region.querySelectorAll(tag)].map((el) => el.textContent);
    await waitFor(() => expect(marked('del').some((text) => text.includes('hladká'))).toBe(true));
    expect(marked('del').find((text) => text.includes('hladká'))).toContain(t('sr.removed'));
    expect(marked('ins').find((text) => text.includes('lesklá'))).toContain(t('sr.added'));
    expect(region.textContent).toContain('Tento odstavec zmizí.');
    expect(region.textContent).toContain('Tento odstavec přibyl.');
    // CH-082: a paragraph almost all new: the old one whole, then the new one whole
    const text = region.textContent!;
    expect(text.indexOf('Úplně jiná stará věta o krčku.')).toBeGreaterThan(-1);
    expect(text.indexOf('Úplně jiná stará věta o krčku.')).toBeLessThan(
      text.indexOf('Zcela nový text říká něco dalšího dnes.'),
    );
    // the name of the chapter changed
    expect(text).toContain(t('chapterName'));
    // unchanged blocks are folded and open on a press
    expect(text).not.toContain('Beze změny dvě.');
    const user = userEvent.setup();
    const fold = within(region).getByRole('button', { name: new RegExp(t('unchanged', { count: 2 })) });
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    await user.click(fold);
    expect(region.textContent).toContain('Beze změny dvě.');
    // the subchapter has its heading
    expect(within(region).getByRole('heading', { level: 3, name: /Hlavice/ })).toBeTruthy();
  });

  it('keeps the choice in the address, and a reload starts from it', async () => {
    history = [
      { ...older, version: 2 },
      { ...older, version: 1, name: 'Jiný název', content: { blocks: [] } },
    ];
    open('/chapters/c1/edit/versions?from=1&to=2');
    await comparison();
    await waitFor(() => expect(calls.some((c) => c.path === '/api/chapters/c1/versions/1')).toBe(true));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: new RegExp(t('newer')) }));
    await user.click(await screen.findByRole('option', { name: new RegExp(t('current')) }));
    await waitFor(() => expect(currentLocation()).toBe('/chapters/c1/edit/versions?from=1&to=current'));
  });

  it('a version that is no longer in the history is said to be gone', async () => {
    open('/chapters/c1/edit/versions?from=7&to=current');
    expect(await screen.findByText(t('gone', { version: 7 }))).toBeTruthy();
    expect(await list()).toBeTruthy();
  });

  it('only one version: says so and compares nothing', async () => {
    history = [];
    open();
    expect(await screen.findByText(t('empty'))).toBeTruthy();
    expect(screen.queryByRole('region', { name: t('compareTitle') })).toBeNull();
  });

  it('a list that cannot be read is said, with a retry', async () => {
    listStatus = 500;
    open();
    const user = userEvent.setup();
    const retry = await screen.findByRole('button', { name: i18n.t('chapters:common.retry') });
    listStatus = 200;
    await user.click(retry);
    expect(await list()).toBeTruthy();
  });

  it('the editor keeps what was typed while the page is open, and the page says the saved state is compared', async () => {
    const user = userEvent.setup();
    open('/chapters/c1/edit');
    await user.type(await screen.findByRole('textbox', { name: 'obsah' }), 'rozepsané');
    const name = await screen.findByDisplayValue(chapter.name);
    await user.type(name, ' dlouhá');
    await user.click(screen.getByRole('button', { name: ta('history') }));
    await waitFor(() => expect(currentLocation()).toBe('/chapters/c1/edit/versions'));
    expect(await screen.findByText(t('unsaved'))).toBeTruthy();
    // hidden, not gone
    expect(screen.queryByRole('textbox', { name: 'obsah' })).toBeNull();
    await user.click(screen.getByRole('button', { name: ta('backToEdit') }));
    await waitFor(() => expect(currentLocation()).toBe('/chapters/c1/edit'));
    expect((await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'obsah' })).value).toBe('rozepsané');
    expect(screen.getByDisplayValue('Stehenní kost dlouhá')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: ta('history') })));
  });

  it('opened by its address, "back to editing" goes to the editor', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: ta('backToEdit') }));
    await waitFor(() => expect(currentLocation()).toBe('/chapters/c1/edit'));
    await act(async () => void goTo(-1));
    expect(currentLocation()).toBe('/chapters/c1/edit');
  });
});

describe('CH-080: names of versions', () => {
  const user = () => userEvent.setup();
  const nameButton = (version: number, key = 'nameOf') => screen.findByRole('button', { name: t(key, { version }) });

  it('names a version; the named one is marked', async () => {
    const u = user();
    open();
    await u.click(await nameButton(2));
    const dialog = await screen.findByRole('dialog', { name: t('nameTitle', { version: 2 }) });
    await u.type(within(dialog).getByRole('textbox', { name: new RegExp(t('nameField')) }), 'Před zkouškou');
    await u.click(within(dialog).getByRole('button', { name: t('nameSave') }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT')).toMatchObject({
        path: '/api/chapters/c1/versions/2/label',
        body: { label: 'Před zkouškou' },
      }),
    );
    expect(await within(await list()).findByText('Před zkouškou')).toBeTruthy();
    expect(within(await list()).getByText(t('kept'))).toBeTruthy();
  });

  it('the limit of named versions is said in words', async () => {
    labelLimit = true;
    const u = user();
    open();
    await u.click(await nameButton(2));
    const dialog = await screen.findByRole('dialog', { name: t('nameTitle', { version: 2 }) });
    await u.type(within(dialog).getByRole('textbox', { name: new RegExp(t('nameField')) }), 'Jedenáctá');
    await u.click(within(dialog).getByRole('button', { name: t('nameSave') }));
    expect(await within(dialog).findByText(t('errors.VERSION_LABEL_LIMIT_REACHED', { max: 10 }))).toBeTruthy();
  });

  it('clearing a name asks first and says when the version may be removed for good', async () => {
    history = [{ ...older, label: 'Loni', savedAt: '2026-01-10T09:30:00Z' }];
    const u = user();
    open();
    await u.click(await nameButton(2, 'renameOf'));
    await u.click(
      within(await screen.findByRole('dialog', { name: t('nameTitle', { version: 2 }) })).getByRole('button', {
        name: t('clear'),
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: t('clearTitle', { version: 2 }) });
    expect(within(dialog).getByText(t('clearOld'))).toBeTruthy();
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    await u.click(within(dialog).getByRole('button', { name: t('clear') }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ label: null }));
  });

  it('a version with 20 newer ones is said to go with the next save', async () => {
    const newer = Array.from({ length: 20 }, (_, i) => ({ ...older, version: 30 - i }));
    history = [...newer, { ...older, label: 'Stará' }];
    current = { ...current, version: 31 };
    const u = user();
    open('/chapters/c1/edit/versions?from=2&to=30');
    await u.click(await nameButton(2, 'renameOf'));
    await u.click(
      within(await screen.findByRole('dialog', { name: t('nameTitle', { version: 2 }) })).getByRole('button', {
        name: t('clear'),
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: t('clearTitle', { version: 2 }) });
    expect(within(dialog).getByText(t('clearBeyond'))).toBeTruthy();
  });
});

describe('CH-082: a large difference and a restore left behind', () => {
  it('above 100 changes only the first three subchapters with changes are opened', async () => {
    const blocks = (word: string) =>
      [1, 2, 3, 4].flatMap((s) => [
        h(`h${s}`, `Podkapitola ${s}`),
        ...Array.from({ length: 30 }, (_, i) => p(`${s}-${i}`, `Odstavec číslo ${i} ${word} text zůstává stejný.`)),
      ]);
    history = [{ ...older, name: chapter.name, content: { blocks: blocks('starý') } }];
    chapter.content = { blocks: blocks('nový') };
    try {
      const u = userEvent.setup();
      open();
      const region = await comparison();
      expect(await within(region).findByText(t('long'))).toBeTruthy();
      const closed = within(region).getByRole('button', { name: t('open', { count: 30 }) });
      const fourth = closed.closest('section')!;
      expect(fourth.textContent).toContain('Podkapitola 4');
      expect(fourth.querySelector('ins')).toBeNull();
      // the open ones are filled a slice at a time, to the end
      await waitFor(() => expect(region.querySelectorAll('ins')).toHaveLength(90), { timeout: 10_000 });
      await u.click(closed);
      await waitFor(() => expect(region.querySelectorAll('ins')).toHaveLength(120), { timeout: 10_000 });
    } finally {
      chapter.content = newerContent;
    }
  });

  it('a restore answered after the page was left does not step further back', async () => {
    const usual = fetchSpy.getMockImplementation()!;
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => (answer = resolve));
    fetchSpy.mockImplementation(async (input, init) => {
      if (!String(input).includes('/restore')) return usual(input, init);
      await gate;
      return json({ ...chapter, version: 4 });
    });
    try {
      const u = userEvent.setup();
      open('/chapters/c1/edit');
      await u.click(await screen.findByRole('button', { name: ta('history') }));
      const region = await comparison();
      await u.click(await within(region).findByRole('button', { name: t('restore', { version: 2 }) }));
      const confirm = within(region).getByRole<HTMLButtonElement>('button', { name: t('confirm') });
      await waitFor(() => expect(confirm.disabled).toBe(false));
      await u.click(confirm);
      await u.click(screen.getByRole('button', { name: ta('backToEdit') }));
      await waitFor(() => expect(currentLocation()).toBe('/chapters/c1/edit'));
      await act(async () => {
        answer();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(currentLocation()).toBe('/chapters/c1/edit');
    } finally {
      fetchSpy.mockImplementation(usual);
    }
  });
});
