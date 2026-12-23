// @vitest-environment jsdom
// A new version of the chapter starts the reader again: it waits for an open dialog, also while the dialog's code is
// still on its way. No dialog is opened before the test: its first opening is the one that waits for the code.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, goTo, loadI18n, remote, testQueryClient } from '../render';

const chapter = {
  id: 'c1',
  name: 'Stehenní kost',
  version: 5,
  state: 'published',
  ownerId: 'alice-sub',
  modelIds: [],
  content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Text.' } as Record<string, unknown> }] },
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let stored = chapter;
const grant = {
  id: 'gr1',
  chapterId: 'c1',
  target: { type: 'all-authenticated' },
  active: true,
  origin: { type: 'direct' },
};
let grants = [grant];
/** What the reading progress says was read last. */
let lastRead: string | null = null;

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('carol-sub', ['student', 'admin'], 'carol')).restore();
  i18n = await loadI18n();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), 'https://app');
      if (pathname === '/api/chapters/c1') return json(stored);
      if (pathname === '/api/chapters/c1/access-grants') return json(grants);
      if (pathname === '/api/chapters/c1/reading-progress')
        return json({ chapterId: 'c1', lastSubchapterId: lastRead, readSubchapterIds: [] });
      if (pathname === '/api/users')
        return json({
          elements: [{ id: 'dana-sub', name: 'Dana Svobodová', roles: ['teacher'] }],
          page: 0,
          size: 50,
          totalElements: 1,
          totalPages: 1,
        });
      return json({ status: 404, code: 'NOT_FOUND' }, 404);
    }),
  );
}, 60_000);
afterEach(() => {
  cleanup();
  stored = chapter;
  grants = [grant];
  lastRead = null;
});
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`chapters:${key}`, options);

it('a version read over the picker does not take the confirmation whose code is still loading', async () => {
  const client = testQueryClient();
  const user = userEvent.setup();
  render(remote(i18n, '/chapters/c1', client));
  await user.click(await screen.findByRole('button', { name: t('owner.button') }));
  const picker = await screen.findByRole('dialog', { name: t('owner.title', { name: chapter.name }) });
  await user.click(await within(picker).findByRole('button', { name: /Dana/ }));
  stored = { ...chapter, version: 6, name: 'Holenní kost' };
  await act(() => client.invalidateQueries());
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  await user.click(within(picker).getByRole('button', { name: t('owner.pick') }));
  const confirm = await screen.findByRole('alertdialog', { name: t('owner.confirm.title') });
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(confirm.isConnected).toBe(true);
  await user.keyboard('{Escape}');
  expect(await screen.findByRole('heading', { level: 1, name: 'Holenní kost' })).toBeTruthy();
});

const pause = () => act(() => new Promise((resolve) => setTimeout(resolve, 60)));
const title = (name: string) => screen.findByRole('heading', { level: 1, name });
const access = (key: string, options: Record<string, unknown> = {}) => i18n.t(`access:${key}`, options);
const removeButton = () =>
  screen.findByRole('button', { name: access('remove.label', { target: access('target.all') }) });

/** The reader with one of its dialogs open, then a new version of the chapter; `close` closes the dialog. */
async function versionUnder(open: (user: ReturnType<typeof userEvent.setup>) => Promise<HTMLElement>) {
  const client = testQueryClient();
  const user = userEvent.setup();
  render(remote(i18n, '/chapters/c1', client));
  await title(chapter.name);
  const opener = await open(user);
  stored = { ...chapter, version: 6, name: 'Holenní kost' };
  await act(() => client.invalidateQueries());
  await pause();
  const at = currentLocation();
  return {
    client,
    user,
    opener,
    restarted: async () => {
      await title('Holenní kost');
      await pause();
      expect(currentLocation()).toBe(at);
    },
  };
}
const openRemoval = async (user: ReturnType<typeof userEvent.setup>) => {
  const button = await removeButton();
  button.focus();
  await user.keyboard('{Enter}');
  await screen.findByRole('alertdialog');
  return button;
};

it('after a dialog closed over a new version, the keyboard is on the button that opened it, on the new page', async () => {
  const { user, opener, restarted } = await versionUnder(openRemoval);
  await user.keyboard('{Escape}');
  await restarted();
  const button = await removeButton();
  expect(button).not.toBe(opener);
  expect(document.activeElement).toBe(button);
});

it('the same after the picker of a new owner', async () => {
  const { user, restarted } = await versionUnder(async (u) => {
    const button = await screen.findByRole('button', { name: t('owner.button') });
    await u.click(button);
    await screen.findByRole('dialog');
    return button;
  });
  await user.keyboard('{Escape}');
  await restarted();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: t('owner.button') }));
});

it('when that button is gone from the new page, the keyboard is on the heading of its panel', async () => {
  const { user, restarted } = await versionUnder(openRemoval);
  grants = [];
  await user.keyboard('{Escape}');
  await restarted();
  await screen.findByText(access('empty.title'), { exact: false });
  await pause();
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: access('title') }));
});

it('the new page stays where the reader was, also when the progress remembers another subchapter', async () => {
  stored = {
    ...chapter,
    content: {
      blocks: [...chapter.content.blocks, { id: 'h1', type: 'header', data: { text: 'Hlavice', level: 1 } }],
    },
  };
  const content = stored.content;
  lastRead = 'h1';
  const client = testQueryClient();
  render(remote(i18n, '/chapters/c1?subchapter=h1', client));
  await title(chapter.name);
  const user = userEvent.setup();
  // Back to the introduction, which has no parameter of its own.
  await user.click(screen.getByRole('link', { name: /Předchozí/ }));
  await pause();
  const at = currentLocation();
  stored = { ...chapter, content, version: 6, name: 'Holenní kost' };
  await act(() => client.invalidateQueries());
  await title('Holenní kost');
  await pause();
  expect(currentLocation()).toBe(at);
});

/** After the removal dialog has closed over a new version: the keyboard is on the new page's "Odebrat". */
async function restartedOnRemoval() {
  const flow = await versionUnder(openRemoval);
  await flow.user.keyboard('{Escape}');
  await flow.restarted();
  expect(document.activeElement).toBe(await removeButton());
  return flow;
}
/** The row, and the button that has the keyboard, leaves the list. */
async function loseTheRow(client: ReturnType<typeof testQueryClient>) {
  grants = [];
  await act(() => client.invalidateQueries());
  await screen.findByText(access('empty.title'), { exact: false });
  await pause();
}
const outside = (tag: string) => document.body.appendChild(document.createElement(tag));

it('a button that leaves the new page passes the keyboard to the heading of its panel', async () => {
  const { client } = await restartedOnRemoval();
  await loseTheRow(client);
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: access('title') }));
});

it('when the whole panel is gone, the focused heading of the page is scrolled to', async () => {
  const { client } = await restartedOnRemoval();
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  // An own chapter of an admin who does not teach: nothing to manage, both panels go.
  stored = { ...stored, ownerId: 'carol-sub', version: stored.version + 1, name: 'Loketní kost' };
  await act(() => client.invalidateQueries());
  const heading = await title('Loketní kost');
  await pause();
  expect(document.activeElement).toBe(heading);
  expect(focus.mock.calls[focus.mock.contexts.lastIndexOf(heading)]).toEqual([{ preventScroll: false }]);
  focus.mockRestore();
});

it.each([
  ['a press somewhere', () => fireEvent.pointerDown(document.body)],
  [
    'the keyboard taken by another part, which then closes',
    () => {
      const other = outside('button');
      other.focus();
      other.remove();
    },
  ],
])('after %s the keyboard is not taken back', async (_, act_) => {
  const { client } = await restartedOnRemoval();
  act_();
  (document.activeElement as HTMLElement).blur();
  await loseTheRow(client);
  expect(document.activeElement).toBe(document.body);
});

it('of two buttons of one name, the one at the same place keeps the keyboard', async () => {
  grants = [grant, { ...grant, id: 'gr2' }];
  const second = async () =>
    (await screen.findAllByRole('button', { name: access('remove.label', { target: access('target.all') }) }))[1]!;
  const { user, restarted } = await versionUnder(async (u) => {
    const button = await second();
    button.focus();
    await u.keyboard('{Enter}');
    await screen.findByRole('alertdialog');
    return button;
  });
  await user.keyboard('{Escape}');
  await restarted();
  expect(document.activeElement).toBe(await second());
});

it('a field without a name of its own is not taken for another one', async () => {
  const stray = document.body.insertBefore(document.createElement('input'), document.body.firstChild);
  try {
    const client = testQueryClient();
    const user = userEvent.setup();
    render(remote(i18n, '/chapters/c1', client));
    await title(chapter.name);
    await user.click(screen.getByRole('button', { name: t('reader.toc.open') }));
    const search = await screen.findByRole('searchbox');
    search.focus();
    stored = { ...chapter, version: 6, name: 'Holenní kost' };
    await act(() => client.invalidateQueries());
    const heading = await title('Holenní kost');
    await pause();
    expect(document.activeElement).toBe(heading);
  } finally {
    stray.remove();
  }
});

it('a chapter opens on the saved subchapter again after one that never opened', async () => {
  stored = {
    ...chapter,
    content: {
      blocks: [...chapter.content.blocks, { id: 'h1', type: 'header', data: { text: 'Hlavice', level: 1 } }],
    },
  };
  lastRead = 'h1';
  render(remote(i18n, '/chapters/c1'));
  await title(chapter.name);
  await pause();
  expect(currentLocation()).toBe('/chapters/c1?subchapter=h1');
  await act(async () => void goTo('/chapters/missing'));
  await pause();
  await act(async () => void goTo('/chapters/c1'));
  await title(chapter.name);
  await pause();
  expect(currentLocation()).toBe('/chapters/c1?subchapter=h1');
});
