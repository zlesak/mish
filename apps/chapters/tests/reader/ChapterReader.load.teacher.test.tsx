// @vitest-environment jsdom
// CH-078: for a teacher the public sample's mark is only a note: with the reader's parts not loading, no message stands
// for it (the administrator's controls have one, ChapterReader.load.test.tsx).
import { render, screen, waitFor } from '@testing-library/react';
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
  ownerId: 'dana-sub',
  modelIds: [],
  content: { blocks: [{ id: 's1', type: 'header', data: { text: 'Head', level: 1 } }] },
};

it('says nothing about the note of the public sample', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) =>
      Response.json(
        new URL(String(input), 'https://app').pathname === '/api/chapters/c1'
          ? chapter
          : { elements: [], total: 0, page: 0 },
      ),
    ),
  );
  const i18n = await loadI18n();
  render(remote(i18n, '/chapters/c1'));
  // The other parts of the page have said theirs.
  await waitFor(() =>
    expect(screen.queryAllByRole('button', { name: i18n.t('common:lazyFailed.retry') })).not.toHaveLength(0),
  );
  const sample = i18n.t('common:lazyFailed.partTitle', { part: i18n.t('chapters:publicSample.part') });
  expect(screen.queryByText(sample)).toBeNull();
  expect(screen.getByRole('heading', { level: 2, name: 'Head' })).toBeDefined();
});
