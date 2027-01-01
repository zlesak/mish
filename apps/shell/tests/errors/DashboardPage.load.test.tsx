// @vitest-environment jsdom
// The overview after sign-in whose code does not load: a message in the page, under the header.
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { paths } from '../../src/paths';
import { freshAuth, tokensFor } from '../auth';

vi.mock('../../src/dashboard/DashboardPage', () => {
  throw new Error('Loading chunk 3 failed.');
});

// Nothing of the page may outlive the test's window: what React has scheduled runs first (#994).
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve));
  vi.unstubAllGlobals();
});

it('keeps the header and says so', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ elements: [], total: 0, page: 0 })),
  );
  const i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  const setup = await freshAuth(tokensFor('bart-sub', ['student'], 'Bart'));
  const { App } = await import('../../src/App');
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[paths.dashboard]}>
        <App />
      </MemoryRouter>
    </I18nextProvider>,
  );
  await act(() => setup.client.restore());
  expect((await screen.findByRole('alert')).textContent).toBe(i18n.t('shell:remote.failedText'));
  expect(screen.getByRole('contentinfo')).toBeDefined();
});
