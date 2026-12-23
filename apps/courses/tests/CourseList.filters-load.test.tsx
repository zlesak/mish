// @vitest-environment jsdom
// The filters of the list load when the panel first opens: when they do not, the list stays.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { fakeAuth, tokensFor } from './auth';
import { loadI18n, remote } from './render';

vi.mock('@mish/ui/notification', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mish/ui/notification')>();
  const failed = Object.assign(new Error('Loading chunk 3 failed.'), { name: 'ChunkLoadError' });
  return { ...actual, lazyRetry: () => actual.lazyRetry(() => Promise.reject(failed)) };
});

it('keeps the list and says so in the panel', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        total: 1,
        page: 0,
        elements: [{ id: 'k1', name: 'Femur', state: 'published', ownerIds: ['alice-sub'], chapterIds: [] }],
      }),
    ),
  );
  const i18n = await loadI18n();
  render(remote(i18n, '/courses'));
  await screen.findByRole('link', { name: 'Femur' });
  await userEvent.setup().click(screen.getByRole('button', { name: new RegExp(i18n.t('courses:list.filters.panel')) }));
  await screen.findByRole('button', { name: i18n.t('common:lazyFailed.retry') });
  expect(screen.getByRole('link', { name: 'Femur' })).toBeDefined();
});
