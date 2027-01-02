// @vitest-environment jsdom
// The parts of the reader that load on their own: each one that does not is a message in its place, the text stays.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';

vi.mock('@mish/ui/notification', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mish/ui/notification')>();
  const failed = Object.assign(new Error('Loading chunk 3 failed.'), { name: 'ChunkLoadError' });
  return { ...actual, lazyRetry: () => actual.lazyRetry(() => Promise.reject(failed)) };
});

const chapter = {
  id: 'c1',
  name: 'Femur',
  version: 1,
  state: 'published',
  ownerId: 'alice-sub',
  modelIds: [],
  content: { blocks: [{ id: 's1', type: 'header', data: { text: 'Head', level: 1 } }] },
};

it('keeps the chapter: the search field, the quizzes and the panels of its owner and admin each say so', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher', 'admin'], 'alice')).restore();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) =>
      Response.json(
        new URL(String(input), 'https://app').pathname === '/api/chapters/c1'
          ? chapter
          : String(input).includes('/access-grants')
            ? []
            : { elements: [], total: 0, page: 0 },
      ),
    ),
  );
  const i18n = await loadI18n();
  render(remote(i18n, '/chapters/c1'));
  const retry = { name: i18n.t('common:lazyFailed.retry') };
  await waitFor(() => expect(screen.queryAllByRole('button', retry)).toHaveLength(5));
  const sample = i18n.t('common:lazyFailed.partTitle', { part: i18n.t('chapters:publicSample.part') });
  expect(screen.getByText(sample)).toBeDefined();
  const user = userEvent.setup();
  const toc = screen.getByRole('button', { name: i18n.t('chapters:reader.toc.open') });
  await user.click(toc);
  await waitFor(() => expect(screen.queryAllByRole('button', retry)).toHaveLength(6));
  // Enter on the retry in place of the search field is that button's, not the next match of a search.
  const panel = within(document.getElementById(toc.getAttribute('aria-controls')!)!);
  panel.getByRole('button', retry).focus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(panel.getByText(i18n.t('common:lazyFailed.text'), { exact: false })).toBeDefined());
  expect(screen.getByRole('heading', { level: 2, name: 'Head' })).toBeDefined();
});
