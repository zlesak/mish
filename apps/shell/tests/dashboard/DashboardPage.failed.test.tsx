// @vitest-environment jsdom
// #818: the overview whose own texts do not come is a failed page with its one retry, never keys.
import type { ComponentType } from 'react';
import { Suspense } from 'react';
import { act, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { MissingTexts } from '../../src/errors/MissingTexts';
import { freshAuth, tokensFor } from '../auth';

vi.mock('../../../../packages/i18n/locales/cs/dashboard.json', () => {
  throw new Error('Loading chunk failed.');
});
vi.mock('../../src/errors/PartFailed', () => ({
  PageFailed: () => <p role="alert">failed page</p>,
  PartFailed: () => null,
}));

it('says so once, on the page itself', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const setup = await freshAuth(tokensFor('bart-sub', ['student'], 'Bart'));
  const { default: Dashboard } = (await import('../../src/dashboard/DashboardPage')) as { default: ComponentType };
  await act(() => setup.client.restore());
  const i18n = await createI18n({ language: 'cs', namespaces: ['shell'] });
  await act(async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <MissingTexts i18n={i18n} />
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter initialEntries={['/dashboard']}>
            <Suspense fallback={<p>waiting</p>}>
              <Dashboard />
            </Suspense>
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    );
  });
  await screen.findByText('failed page');
  await act(() => new Promise((done) => setTimeout(done, 50)));
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(document.body.textContent).toBe('failed page');
}, 60_000);
