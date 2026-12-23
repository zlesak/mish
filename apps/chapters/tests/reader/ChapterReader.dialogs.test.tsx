// @vitest-environment jsdom
// A new version of the chapter starts the reader again: it waits for an open dialog, also while the dialog's code is
// still on its way. No dialog is opened before the test: its first opening is the one that waits for the code.
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, testQueryClient } from '../render';

const chapter = {
  id: 'c1',
  name: 'Stehenní kost',
  version: 5,
  state: 'published',
  ownerId: 'alice-sub',
  modelIds: [],
  content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Text.' } }] },
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let stored = chapter;

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('carol-sub', ['student', 'admin'], 'carol')).restore();
  i18n = await loadI18n();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), 'https://app');
      if (pathname === '/api/chapters/c1') return json(stored);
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
afterEach(() => cleanup());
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
