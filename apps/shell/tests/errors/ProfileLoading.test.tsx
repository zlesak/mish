// @vitest-environment jsdom
// #666: the profile is a lazy page of the shell, like the overview.
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';

vi.mock('../../src/profile/ProfilePage', () => new Promise(() => undefined));

// Nothing of the page may outlive the test's window: what React has scheduled runs first (#994).
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve));
  vi.unstubAllGlobals();
});

it('is not part of the first load: its placeholder stands while the code is on its way', async () => {
  const i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  const setup = await freshAuth(tokensFor('bart-sub', ['student'], 'Bart'));
  const { App } = await import('../../src/App');
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={['/profile']}>
        <App />
      </MemoryRouter>
    </I18nextProvider>,
  );
  await act(() => setup.client.restore());
  expect(screen.getAllByRole('status').map((node) => node.textContent)).toContain(i18n.t('shell:remote.loading'));
});
