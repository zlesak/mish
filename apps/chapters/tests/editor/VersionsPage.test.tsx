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

const model = (id: string) => ({
  id,
  name: id === 'm1' ? 'Femur' : 'Tibia',
  state: 'published',
  model: { id: `f-${id}` },
  otherTextures: [{ id: `x-${id}`, name: 'Povrch', areas: [{ areaId: 'a1', name: `Oblast ${id}`, color: '#ff0000' }] }],
});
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
/** What the server holds now: the editor reads it once, the comparison again when it was saved meanwhile. */
let served: Record<string, unknown>;
let modelStatus: number;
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
  if (url.pathname === '/api/chapters/c1') return json(served);
  if (url.pathname === '/api/models/batch')
    return modelStatus === 200
      ? json(['m1', 'm2'].filter((id) => url.searchParams.getAll('ids').includes(id)).map(model))
      : problem(modelStatus, 'INTERNAL_ERROR');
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
  served = chapter;
  modelStatus = 200;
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
    // replaced long ago: the next state is that old too
    current = { ...current, savedAt: '2026-01-11T09:30:00Z' };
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
      const closed = within(region).getByRole('button', { name: t('open', { count: 30, title: 'Podkapitola 4' }) });
      expect(closed.getAttribute('aria-expanded')).toBe('false');
      const fourth = closed.closest('section')!;
      expect(fourth.textContent).toContain('Podkapitola 4');
      expect(fourth.querySelector('ins')).toBeNull();
      // the open ones are filled a slice at a time, to the end
      await waitFor(() => expect(region.querySelectorAll('ins')).toHaveLength(90), { timeout: 10_000 });
      await u.click(closed);
      await waitFor(() => expect(region.querySelectorAll('ins')).toHaveLength(120), { timeout: 10_000 });
      // the button stays, with the keyboard on it
      expect(closed.getAttribute('aria-expanded')).toBe('true');
      expect(document.activeElement).toBe(closed);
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

/** The page with one earlier version and the given two states. */
function states(before: object, after: object) {
  history = [{ ...older, name: chapter.name, ...before } as typeof older];
  served = { ...chapter, ...after };
  return open();
}
const group = async (region: HTMLElement, name: string | RegExp) =>
  within(region).findByRole('group', { name }, { timeout: 5_000 });
const titled = (status: string, kind: string) =>
  t('change', { status: t(`status.${status}`), kind: t(`kind.${kind}`) });
const blocks = (...list: object[]) => ({ content: { blocks: list } });

describe('CH-082: every kind of change, old and new in their places', () => {
  it('the chapter data: description, default model and main area, each old to new; an empty side is "žádná"', async () => {
    const content = blocks(h('s1', 'Hlavice'), p('a', 'Text.'));
    states(
      { ...content, description: null, mainModelId: 'm1', mainAreas: [] },
      {
        ...content,
        description: 'Nový popis',
        mainModelId: 'm2',
        mainAreas: [{ headingBlockId: 's1', textureId: 'x-m2', areaId: 'a1' }],
      },
    );
    const region = await comparison();
    const description = await group(region, t('description'));
    expect(description.querySelector('del')).toBeNull();
    expect(description.textContent).toContain(t('noArea'));
    expect(description.querySelector('ins')!.textContent).toContain('Nový popis');
    const main = await group(region, t('defaultModel'));
    await waitFor(() => expect(main.querySelector('del')!.textContent).toContain('Femur'));
    expect(main.querySelector('ins')!.textContent).toContain('Tibia');
    const area = await group(region, t('mainArea'));
    await waitFor(() => expect(area.querySelector('ins')!.textContent).toContain('Oblast m2'));
    expect(area.textContent).toContain(t('noArea'));
  });

  it('a subchapter model: the older struck out, the newer inserted', async () => {
    const content = blocks(h('s1', 'Hlavice'), p('a', 'Text.'));
    states(
      { ...content, subchapterModels: [{ headingBlockId: 's1', modelId: 'm1' }] },
      { ...content, subchapterModels: [{ headingBlockId: 's1', modelId: 'm2' }] },
    );
    const box = await group(await comparison(), t('model'));
    await waitFor(() => expect(box.querySelector('del')!.textContent).toContain('Femur'));
    expect(box.querySelector('ins')!.textContent).toContain('Tibia');
  });

  it('a moved subchapter, and a block moved to another subchapter', async () => {
    const one = [h('s1', 'Prvni'), p('a', 'Alfa beta gama.'), p('b', 'Delta epsilon.')];
    const two = [h('s2', 'Druha'), p('c', 'Zeta eta theta.')];
    const three = [h('s3', 'Treti'), p('d', 'Jota kappa.'), p('e', 'Lambda my.')];
    states(blocks(...one, ...two, ...three), blocks(...three, ...one, ...two));
    await group(await comparison(), t('place'));
    cleanup();
    states(blocks(...one, ...two), blocks(one[0]!, one[2]!, ...two, one[1]!));
    const region = await comparison();
    await group(region, t('movedAway', { count: 1 }));
    const first = within(region).getByRole('heading', { level: 3, name: /Prvni/ });
    expect(first.textContent).not.toContain(t('noChange'));
  });

  it('a table, a list and an image, with signs and words besides the colour', async () => {
    const table = (cell: string) => ({ id: 't', type: 'table', data: { content: [['Kost', cell]] } });
    const list_ = (item: string) => ({
      id: 'l',
      type: 'list',
      data: { style: 'unordered', items: [{ content: item, items: [] }] },
    });
    const image = (alt: string) => ({
      id: 'i',
      type: 'image',
      data: { file: { url: 'https://x/y.png' }, alt, caption: 'Popisek obrazku' },
    });
    states(
      blocks(table('stehenni dlouha'), list_('hlavice kulata'), image('lebka zepredu'), p('z', 'Zmizi.')),
      blocks(table('stehenni silna'), list_('hlavice hladka'), image('lebka zezadu'), p('n', 'Pribude uplne jiny.')),
    );
    const region = await comparison();
    for (const [kind, before, after] of [
      ['table', 'dlouha', 'silna'],
      ['list', 'kulata', 'hladka'],
      ['image', 'zepredu', 'zezadu'],
    ] as const) {
      const box = await group(region, titled('changed', kind));
      expect(box.querySelector('del')!.textContent).toContain(before);
      expect(box.querySelector('ins')!.textContent).toContain(after);
      expect(box.querySelector('[aria-hidden="true"]')!.textContent).toContain('±');
    }
    const added = await group(region, titled('added', 'paragraph'));
    expect(added.querySelector('[aria-hidden="true"]')!.textContent).toContain('+');
    const removed = await group(region, titled('removed', 'paragraph'));
    expect(removed.querySelector('[aria-hidden="true"]')!.textContent).toContain('−');
  });

  it('only spaces differ: said as spacing, not as a setting of the block', async () => {
    states(blocks(p('a', 'Dve slova.')), blocks(p('a', 'Dve  slova.')));
    const box = await group(await comparison(), titled('changed', 'paragraph'));
    expect(box.textContent).toContain(t('spacingChanged'));
    expect(box.textContent).not.toContain(t('otherSetting'));
  });

  it('an added subchapter has its title once', async () => {
    states(blocks(p('a', 'Uvod.')), blocks(p('a', 'Uvod.'), h('s9', 'Pridana cast'), p('b', 'Text.')));
    const region = await comparison();
    await group(region, t('status.added'));
    expect(within(region).getAllByRole('heading', { name: /Pridana cast/ })).toHaveLength(1);
  });

  it('long parts are drawn a slice at a time', async () => {
    const changed = (word: string) =>
      Array.from({ length: 70 }, (_, i) => p(`c${i}`, `Odstavec ${i} ${word} text zustava.`));
    const added = Array.from({ length: 70 }, (_, i) => p(`n${i}`, `Pridany ${i}`));
    let groups = 0;
    let paragraphs = 0;
    const jumps = { groups: 0, paragraphs: 0 };
    const observer = new MutationObserver(() => {
      const g = document.querySelectorAll('[role="group"][data-kind="changed"]').length;
      const a = [...document.querySelectorAll('p')].filter((el) => el.textContent?.startsWith('Pridany ')).length;
      jumps.groups = Math.max(jumps.groups, g - groups);
      jumps.paragraphs = Math.max(jumps.paragraphs, a - paragraphs);
      groups = g;
      paragraphs = a;
    });
    observer.observe(document.body, { childList: true, subtree: true });
    states(blocks(...changed('stary')), blocks(...changed('novy'), h('s9', 'Nova'), ...added));
    await waitFor(() => expect([groups, paragraphs]).toEqual([70, 70]), { timeout: 10_000 });
    observer.disconnect();
    expect(jumps.groups).toBeLessThanOrEqual(25);
    expect(jumps.paragraphs).toBeLessThanOrEqual(25);
  });
});

describe('CH-081: the choice, and what cannot be read', () => {
  const two = () => [
    { ...older, version: 2 },
    { ...older, version: 1 },
  ];

  it.each(['?from=abc', '?from=', '?from=0&to=x'])('%s is no choice: the default', async (query) => {
    open(`/chapters/c1/edit/versions${query}`);
    await group(await comparison(), titled('removed', 'paragraph'));
    expect(document.body.textContent).not.toMatch(/NaN|Verze 0/);
  });

  it('with one version nothing is marked as compared', async () => {
    history = [];
    open();
    await list();
    expect(screen.queryByText(t('chosenOlder'))).toBeNull();
  });

  it('a named current state is still said to be current; named choices say their number', async () => {
    current = { ...current, label: 'Stejne' };
    history = [{ ...older, label: 'Stejne' }];
    const u = userEvent.setup();
    open();
    expect(within(await list()).getByText(t('currentNamed', { name: 'Stejne' }))).toBeTruthy();
    await u.click(await screen.findByRole('button', { name: new RegExp(t('newer')) }));
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent);
    expect(options[0]).toContain(t('numbered', { name: t('currentNamed', { name: 'Stejne' }), version: 3 }));
    expect(options[1]).toContain(t('numbered', { name: 'Stejne', version: 2 }));
  });

  it('a listed version the server no longer has is said to be gone', async () => {
    const usual = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation(async (input, init) =>
      String(input).endsWith('/versions/2') ? problem(404, 'NOT_FOUND') : usual(input, init),
    );
    try {
      open();
      expect(await screen.findByText(t('gone', { version: 2 }))).toBeTruthy();
    } finally {
      fetchSpy.mockImplementation(usual);
    }
  });

  it('"Porovnat se současnou" chooses that version and takes the reader to the comparison', async () => {
    history = two();
    const u = userEvent.setup();
    open();
    await u.click(await screen.findByRole('button', { name: t('withCurrentOf', { version: 1 }) }));
    await waitFor(() => expect(currentLocation()).toBe('/chapters/c1/edit/versions?from=1&to=current'));
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: t('compareTitle') }));
  });

  it('restore sends the chosen older version; asking and cancelling keep the keyboard', async () => {
    history = two();
    const u = userEvent.setup();
    open('/chapters/c1/edit/versions?from=1&to=2');
    const ask = await screen.findByRole('button', { name: t('restore', { version: 1 }) });
    await u.click(ask);
    const cancel = screen.getByRole('button', { name: t('cancel') });
    expect(document.activeElement).toBe(cancel);
    await u.click(cancel);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t('restore', { version: 1 }) }));
    await u.click(document.activeElement!);
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: t('confirm') });
    await waitFor(() => expect(confirm.disabled).toBe(false));
    await u.click(confirm);
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')?.path).toBe('/api/chapters/c1/versions/1/restore'),
    );
  });

  it('a version that cannot be read for the restore has a retry; offline it is said', async () => {
    const usual = fetchSpy.getMockImplementation()!;
    history = two();
    let status = 500;
    fetchSpy.mockImplementation(async (input, init) =>
      String(input).endsWith('/versions/1') && status !== 200 ? problem(status, 'INTERNAL_ERROR') : usual(input, init),
    );
    try {
      const u = userEvent.setup();
      open('/chapters/c1/edit/versions?from=1&to=2');
      await u.click(await screen.findByRole('button', { name: t('restore', { version: 1 }) }));
      const group_ = screen.getByRole('group', { name: t('confirmText', { version: 1 }) });
      const retry = await within(group_).findByRole('button', { name: i18n.t('chapters:common.retry') });
      status = 200;
      await u.click(retry);
      await waitFor(() =>
        expect(screen.getByRole<HTMLButtonElement>('button', { name: t('confirm') }).disabled).toBe(false),
      );
    } finally {
      fetchSpy.mockImplementation(usual);
    }
  });

  it('offline, a version not read yet is said to need a connection', async () => {
    history = two();
    const u = userEvent.setup();
    open();
    await group(await comparison(), titled('removed', 'paragraph'));
    const { onlineManager } = await import('@tanstack/react-query');
    onlineManager.setOnline(false);
    try {
      await u.click(screen.getByRole('button', { name: t('withCurrentOf', { version: 1 }) }));
      expect(await screen.findByText(t('offline'))).toBeTruthy();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('model names that could not be read are not said to be unavailable, and can be read again', async () => {
    const content = blocks(h('s1', 'Hlavice'), p('a', 'Text.'));
    modelStatus = 500;
    states({ ...content, mainModelId: 'm1' }, { ...content, mainModelId: 'm2' });
    const region = await comparison();
    const retry = await within(region).findByRole(
      'button',
      { name: i18n.t('chapters:common.retry') },
      { timeout: 5_000 },
    );
    expect(region.textContent).toContain(t('modelUnread'));
    expect(region.textContent).not.toContain(i18n.t('chapters:editor.models.unknown'));
    modelStatus = 200;
    await userEvent.setup().click(retry);
    await waitFor(() => expect(region.textContent).toContain('Tibia'));
  });

  it('a chapter saved by somebody else meanwhile: the current side is read, not the editor’s copy', async () => {
    const u = userEvent.setup();
    open('/chapters/c1/edit');
    await screen.findByDisplayValue(chapter.name);
    served = { ...chapter, version: 4, content: { blocks: [p('x', 'Ulozil nekdo jiny.')] } };
    current = { ...current, version: 4 };
    await u.click(screen.getByRole('button', { name: ta('history') }));
    const region = await comparison();
    await waitFor(() => expect(region.textContent).toContain('Ulozil nekdo jiny.'));
  });
});

describe('CH-080: names and what clearing them does', () => {
  const clearDialog = async (version: number) => {
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: t('renameOf', { version }) }));
    await u.click(
      within(await screen.findByRole('dialog', { name: t('nameTitle', { version }) })).getByRole('button', {
        name: t('clear'),
      }),
    );
    return screen.findByRole('dialog', { name: t('clearTitle', { version }) });
  };
  const old = '2026-01-10T09:30:00Z';

  it('of the current state: only the name goes', async () => {
    current = { ...current, label: 'Ted' };
    open();
    expect(within(await clearDialog(3)).getByText(t('clearCurrent'))).toBeTruthy();
  });

  it('the 180 days run from the replacement, not from the save', async () => {
    history = [{ ...older, label: 'Stara', savedAt: old }];
    open();
    expect(within(await clearDialog(2)).getByText(t('clearKept'))).toBeTruthy();
  });

  it('19 newer states without a name: kept among the last 20', async () => {
    history = [...Array.from({ length: 18 }, (_, i) => ({ ...older, version: 30 - i })), { ...older, label: 'Stara' }];
    current = { ...current, version: 31 };
    open('/chapters/c1/edit/versions?from=2&to=30');
    expect(within(await clearDialog(2)).getByText(t('clearKept'))).toBeTruthy();
  });

  it('a name of invisible characters only is said at the field and not sent', async () => {
    const u = userEvent.setup();
    open();
    await u.click(await screen.findByRole('button', { name: t('nameOf', { version: 2 }) }));
    const dialog = await screen.findByRole('dialog', { name: t('nameTitle', { version: 2 }) });
    await u.type(within(dialog).getByRole('textbox', { name: new RegExp(t('nameField')) }), '\u200B\u2060');
    await u.click(within(dialog).getByRole('button', { name: t('nameSave') }));
    expect(await within(dialog).findByText(t('nameInvisible'))).toBeTruthy();
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
  });
});
