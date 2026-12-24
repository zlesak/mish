// @vitest-environment jsdom
// NAV-012: the form that does not arrive is named, so that it is told apart from the other parts of the chapter.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { I18nextProvider } from '@mish/i18n';
import AccessPanel from '../../src/reader/AccessPanel';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, testQueryClient } from '../render';

vi.mock('@mish/ui/notification', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mish/ui/notification')>();
  const failed = Object.assign(new Error('Loading chunk 9 failed.'), { name: 'ChunkLoadError' });
  return { ...actual, lazyRetry: () => actual.lazyRetry(() => Promise.reject(failed)) };
});

it('names the form in its message', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  vi.stubGlobal('fetch', async () => new Response('[]', { headers: { 'Content-Type': 'application/json' } }));
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
  const i18n = await loadI18n();
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={testQueryClient()}>
        <MemoryRouter>
          <AccessPanel chapter={{ id: 'c1', name: 'Femur', version: 1, state: 'draft', ownerId: 'alice-sub' }} />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await userEvent.setup().click(await screen.findByRole('button', { name: i18n.t('access:add.title') }));
  const part = i18n.t('access:add.title');
  expect(await screen.findByText(i18n.t('common:lazyFailed.partTitle', { part }))).toBeDefined();
});
