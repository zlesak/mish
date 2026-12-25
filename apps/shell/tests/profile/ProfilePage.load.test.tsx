// @vitest-environment jsdom
// "Moje studium" whose code does not load: the account and the settings of the profile stay.
import { act, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';

vi.mock('../../src/profile/MyStudy', () => {
  throw new Error('Loading chunk 3 failed.');
});
vi.mock('../../src/profile/LearningData', () => {
  throw new Error('Loading chunk 3 failed.');
});

it('keeps the page and says so twice', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  const i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'tour'] });
  const setup = await freshAuth(tokensFor('bart-sub', ['student'], 'Bart'));
  const { ProfilePage } = await import('../../src/profile/ProfilePage');
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={['/profile']}>
        <ProfilePage />
      </MemoryRouter>
    </I18nextProvider>,
  );
  await act(() => setup.client.restore());
  expect(await screen.findAllByRole('alert')).toHaveLength(2);
  // Each under the heading of the part that is missing, and each names it (#667).
  for (const title of ['study.title', 'data.title']) {
    const name = i18n.t(`profile:${title}`);
    const section = screen.getByRole('region', { name });
    expect(within(section).getByRole('alert').textContent).toBe(i18n.t('shell:remote.partFailed', { part: name }));
    expect(within(section).getByRole('button', { name: i18n.t('shell:error.retry') })).toBeDefined();
  }
  expect(screen.getByRole('heading', { level: 1, name: i18n.t('profile:title') })).toBeDefined();
  expect(screen.getByRole('heading', { level: 2, name: i18n.t('profile:settings') })).toBeDefined();
});
