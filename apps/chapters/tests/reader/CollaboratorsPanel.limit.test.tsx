// @vitest-environment jsdom
// "Spolupracovníci" at the limit (CRS-034, #393): after the 50th add "Přidat spolupracovníka" is off, so the keyboard
// goes to the new row's "Odebrat", never <body>. The test starts at 49 rows and adds one. In its own file so the row's
// right select can be a stand-in (#465): 50 real selects re-rendered on every step of the picker made the test slow
// enough to time out on a CI runner, and the select plays no part here (CollaboratorsPanel.test.tsx tests it).
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import CollaboratorsPanel from '../../src/reader/CollaboratorsPanel';
import { loadI18n, testQueryClient } from '../render';
import { fakeAuth, tokensFor } from '../auth';

vi.mock('@mish/ui/select', () => ({ Select: () => null }));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const eva = { userId: 'eva-sub', name: 'Eva Třetí', login: 'eva', right: 'share' as const };
let collaborators = Array.from({ length: 49 }, (_, i) => ({
  userId: `t-${i}`,
  name: `Učitel ${i}`,
  login: `t${i}`,
  right: 'share' as const,
}));
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const key = `${init?.method ?? 'GET'} ${url.pathname}`;
  if (key === 'GET /api/chapters/c1/collaborators') return json({ elements: collaborators });
  if (key === 'PUT /api/chapters/c1/collaborators/eva-sub') {
    collaborators = [...collaborators, eva];
    return json({ elements: collaborators });
  }
  if (key === 'GET /api/users/teachers') return json([{ id: 'eva-sub', name: 'Eva Třetí', login: 'eva' }]);
  return json({ type: 'about:blank', title: 'NOT_FOUND', status: 404, code: 'NOT_FOUND' }, 404);
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  await import('@mish/ui/select-dialog');
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
afterEach(() => cleanup());
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`access:${key}`, options);

describe('the collaborators of a chapter at the limit (CRS-034)', () => {
  it('after the 50th add "Přidat spolupracovníka" is off and the keyboard is on the new row', async () => {
    const user = userEvent.setup({ delay: null });
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={testQueryClient()}>
          <MemoryRouter>
            <CollaboratorsPanel chapterId="c1" ownerId="alice-sub" />
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    );
    const list = await screen.findByRole('list', { name: t('collaborators.list') });
    expect(list.children).toHaveLength(49);
    // Found once: the button stays the same element, and a role query over 50 rows in every waitFor round is slow.
    const add = screen.getByRole('button', { name: t('collaborators.add') });
    expect(add.hasAttribute('disabled')).toBe(false);

    await user.click(add);
    const dialog = await screen.findByRole('dialog', { name: t('collaborators.picker.title') });
    await user.click(within(dialog).getByRole('searchbox'));
    await user.paste('uči');
    await user.click(await within(dialog).findByRole('button', { name: /Eva Třetí/ }));
    await user.click(within(dialog).getByRole('button', { name: t('collaborators.picker.pick') }));

    await waitFor(() => expect(list.children).toHaveLength(50));
    expect(add.hasAttribute('disabled')).toBe(true);
    const row = within(list.lastElementChild as HTMLElement).getByRole('button', {
      name: t('collaborators.remove.label', { name: 'Eva Třetí' }),
    });
    await waitFor(() => expect(document.activeElement).toBe(row));
  });
});
