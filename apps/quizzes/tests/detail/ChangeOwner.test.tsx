// @vitest-environment jsdom
// The picker of a new owner of a quiz, before a teacher can be chosen (#789).
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { ChangeOwner } from '../../src/detail/ChangeOwner';
import { loadI18n } from '../render';
import { fakeAuth, tokensFor } from '../auth';

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
const dana = { id: 'dana-sub', name: 'Dana Svobodová', roles: ['teacher'], lastSeen: '2026-11-29T10:00:00Z' };
const teachers = { elements: [dana], page: 0, size: 100, totalElements: 1, totalPages: 1 };
let usersAnswer: () => Promise<Response>;

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('carol-sub', ['student', 'admin'], 'carol')).restore();
  i18n = await loadI18n();
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/select-dialog')]);
  vi.stubGlobal('fetch', () => usersAnswer());
}, 60_000);
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});
const t = (key: string) => i18n.t(`quizzes:detail.owner.${key}`, { name: 'Stehenní kost' });

async function open(user = userEvent.setup()) {
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ChangeOwner
          quiz={{ id: 'x1', name: 'Stehenní kost', version: 5, ownerId: 'alice-sub' } as never}
          isAdmin
          onChanged={() => undefined}
        />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await user.click(screen.getByRole('button', { name: t('button') }));
  return screen.findByRole('dialog', { name: t('title') });
}

describe('the picker before a teacher can be chosen', () => {
  it('while the teachers load it says that it is loading, not that none was found', async () => {
    let arrive!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => (arrive = resolve));
    usersAnswer = () => held;
    const picker = await open();
    expect(within(picker).getByRole('status').textContent).toBe(t('loading'));
    expect(within(picker).queryByText(t('empty.title'))).toBeNull();
    arrive(json(teachers));
    await within(picker).findByRole('button', { name: /Dana Svobodová/ });
  });

  it('"Vybrat" waits for a choice with a name: the present owner who is not listed is none', async () => {
    usersAnswer = () => Promise.resolve(json(teachers));
    const user = userEvent.setup();
    const picker = await open(user);
    const other = await within(picker).findByRole('button', { name: /Dana Svobodová/ });
    const pick = within(picker).getByRole<HTMLButtonElement>('button', { name: t('pick') });
    expect(pick.disabled).toBe(true);
    await user.click(other);
    expect(pick.disabled).toBe(false);
  });

  it('offline, the load that cannot start is not said to be under way', async () => {
    onlineManager.setOnline(false);
    const picker = await open();
    await within(picker).findByText(i18n.t('common:noConnection'));
    expect(within(picker).getByText(t('error'))).toBeTruthy();
    expect(within(picker).queryByText(t('loading'))).toBeNull();
    expect(within(picker).queryByText(t('empty.title'))).toBeNull();
    expect(within(picker).getByRole('status').textContent).toBe(`${t('error')}. ${i18n.t('common:noConnection')}`);
  });

  it('a list that cannot be loaded is said as that, not as no teachers', async () => {
    const refused = { type: 'about:blank', title: 'x', status: 403, code: 'NOT_PERMITTED' };
    usersAnswer = () => Promise.resolve(new Response(JSON.stringify(refused), { status: 403 }));
    const picker = await open();
    await within(picker).findByRole('heading', { name: t('error') });
    expect(within(picker).getByText(i18n.t('errors:NOT_PERMITTED'))).toBeTruthy();
    expect(within(picker).getByRole('status').textContent).toBe(`${t('error')}. ${i18n.t('errors:NOT_PERMITTED')}`);
  });
});
