// @vitest-environment jsdom
// "Moje skupiny" in a student's profile (#1057, CRS-046): each group with its teacher, whom to ask to leave, joining.
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import MyGroups from '../../src/profile/MyGroups';

vi.mock('@mish/auth', async (original) => ({
  ...(await original<typeof import('@mish/auth')>()),
  authFetch: (url: string, init?: RequestInit) => fetch(url, init),
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let elements: unknown[] = [];
let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`profile:groups.${key}`, options);

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'profile'] });
});
beforeEach(() => {
  vi.stubGlobal('fetch', async () => json({ elements }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <MyGroups />
        </MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>,
  );

describe('Moje skupiny', () => {
  it('lists each group with its teacher and says whom to ask to leave', async () => {
    elements = [
      { id: 'g1', name: 'Anatomie 1. ročník', ownerName: 'Alice Nováková' },
      { id: 'g2', name: 'Kroužek', ownerName: null },
    ];
    show();
    const list = await screen.findByRole('list', { name: t('list') });
    const rows = [...list.children];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Anatomie 1. ročník');
    expect(rows[0]!.textContent).toContain(t('teacher', { name: 'Alice Nováková' }));
    expect(rows[1]!.textContent).toContain(t('unknownTeacher'));
    expect(screen.getByText(t('leave'))).toBeTruthy();
    expect(screen.getByRole('link', { name: t('join') }).getAttribute('href')).toBe('/courses/join');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('with no group: says so and offers joining with a code', async () => {
    elements = [];
    show();
    expect(await screen.findByText(t('empty'))).toBeTruthy();
    expect(screen.getByRole('link', { name: t('join') }).getAttribute('href')).toBe('/courses/join');
    expect(screen.queryByText(t('leave'))).toBeNull();
  });
});
