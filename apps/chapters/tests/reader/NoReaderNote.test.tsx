// @vitest-environment jsdom
// CRS-013: the page of a published chapter tells its manager that no student reads it, with the way to the access.
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nextProvider } from '@mish/i18n';
import { NoReaderNote } from '../../src/reader/NoReaderNote';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, testQueryClient } from '../render';

afterEach(() => cleanup());

it.each([
  { what: 'without any access', grants: [], said: true },
  { what: 'with an access that is over', grants: [{ id: 'a', active: false }], said: true },
  { what: 'with an access that applies', grants: [{ id: 'a', active: true }], said: false },
])('$what', async ({ grants, said }) => {
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
  const fetched = vi.fn(async () => Response.json(grants));
  vi.stubGlobal('fetch', fetched);
  const i18n = await loadI18n();
  const client = testQueryClient();
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <NoReaderNote chapterId="c1" />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await waitFor(() => expect(fetched).toHaveBeenCalled());
  await waitFor(() => expect(client.isFetching()).toBe(0));
  const link = screen.queryByRole('link', { name: i18n.t('chapters:reader.nobody.link') });
  expect(link?.getAttribute('href') ?? null).toBe(said ? '#access-title' : null);
});
