// @vitest-environment jsdom
import { Suspense } from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';

// #1003, AN-070: a teacher or an admin finds the words of the notice again in the profile.
afterEach(cleanup);

describe('the profile of a teacher (AN-070)', () => {
  it('keeps what the application records, without an objection and without a request', async () => {
    const i18n = await createI18n({ namespaces: ['shell', 'profile', 'study'] });
    const setup = await freshAuth(tokensFor('alice-sub', ['student', 'teacher'], 'Alice'));
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 404 }));
    vi.stubGlobal('fetch', fetchSpy);
    const { ProfilePage } = await import('../../src/profile/ProfilePage');
    await act(() => setup.client.restore());
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter initialEntries={['/profile']}>
            <Suspense fallback={null}>
              <ProfilePage />
            </Suspense>
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    );
    const section = within(screen.getByRole('region', { name: i18n.t('study:notice.staff.title') }));
    expect(section.getByText(i18n.t('study:notice.staff.teacher'))).toBeTruthy();
    expect(section.getByRole('link').getAttribute('href')).toBe('/info#learning-analytics');
    expect(section.queryByRole('checkbox')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
