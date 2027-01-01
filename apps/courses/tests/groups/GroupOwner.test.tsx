// @vitest-environment jsdom
// The owner of a group (CRS-043, #1025): the admin sees who it is in the list and on the page and hands the group over
// to another teacher; nobody else sees either (a teacher: Groups.test.tsx).
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { showToast } from '@mish/ui/toast';
import { loadI18n, remote } from '../render';
import { fakeAuth, tokensFor } from '../auth';

vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const teachers = [
  { id: 'alice-sub', name: 'Alice Nováková', roles: ['teacher'], lastSeen: '2026-12-01T10:00:00Z' },
  { id: 'dana-sub', name: 'Dana Svobodová', roles: ['teacher'], lastSeen: '2026-12-01T10:00:00Z' },
];
let owner: { id: string; name: string | null };
let version = 3;
let source = 'manual';
let refuse = false;
const group = () => ({
  id: 'g1',
  name: 'Anatomie',
  description: null,
  source,
  version,
  ownerId: owner.id,
  ownerName: owner.name,
  memberCount: 0,
  members: [],
  joinCode: null,
});
const sent: unknown[] = [];

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('carol-sub', ['student', 'admin'], 'carol')).restore();
  i18n = await loadI18n();
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/select-dialog')]);
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'https://app');
    const key = `${init?.method ?? 'GET'} ${url.pathname}`;
    if (key === 'GET /api/groups') return json({ total: 1, page: 0, elements: [group()] });
    if (key === 'GET /api/groups/g1') return json(group());
    if (key === 'GET /api/users') return json({ elements: teachers, page: 0, size: 100, total: teachers.length });
    if (key === 'PUT /api/groups/g1/owner') {
      const body = JSON.parse(String(init?.body)) as { ownerId: string; version: number };
      sent.push(body);
      if (refuse)
        return json(
          {
            type: 'about:blank',
            title: 'x',
            status: 422,
            code: 'VALIDATION_FAILED',
            errors: [{ pointer: '/ownerId', code: 'OWNER_NOT_TEACHER' }],
          },
          422,
        );
      owner = teachers.find((u) => u.id === body.ownerId)!;
      version++;
      return json(group());
    }
    return json({ type: 'about:blank', title: 'x', status: 404, code: 'NOT_FOUND' }, 404);
  });
}, 60_000);
beforeEach(() => {
  owner = { id: 'alice-sub', name: 'Alice Nováková' };
  version = 3;
  source = 'manual';
  refuse = false;
  sent.length = 0;
  vi.mocked(showToast).mockClear();
});
afterEach(cleanup);
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`groups:${key}`, options);
const shownOwner = (name: string) => t('detail.owner.current', { owner: name });
const button = () => screen.queryByRole('button', { name: t('detail.owner.button') });

async function handOver() {
  const user = userEvent.setup();
  render(remote(i18n, '/courses/groups/g1'));
  await user.click(await screen.findByRole('button', { name: t('detail.owner.button') }));
  const picker = await screen.findByRole('dialog', { name: t('detail.owner.title', { name: 'Anatomie' }) });
  await user.click(await within(picker).findByRole('button', { name: /Dana Svobodová/ }));
  await user.click(within(picker).getByRole('button', { name: t('detail.owner.pick') }));
  const confirm = await screen.findByRole('alertdialog', { name: t('detail.owner.confirm.title') });
  expect(sent).toEqual([]);
  await user.click(within(confirm).getByRole('button', { name: t('detail.owner.confirm.button') }));
  return confirm;
}

describe('CRS-043: the owner of a group', () => {
  it('the admin hands the group over after a confirmation, and the page then names the new owner', async () => {
    await handOver();
    await screen.findByText(shownOwner('Dana Svobodová'));
    expect(sent).toEqual([{ ownerId: 'dana-sub', version: 3 }]);
    expect(showToast).toHaveBeenCalledWith({
      tone: 'success',
      title: t('detail.owner.done', { name: 'Anatomie', owner: 'Dana Svobodová' }),
    });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('a refused owner is said in the confirmation', async () => {
    refuse = true;
    const confirm = await handOver();
    expect((await within(confirm).findByRole('alert')).textContent).toBe(t('detail.owner.notTeacher'));
  });

  it('the admin reads the owner in the list; an owner who is not known has a neutral label', async () => {
    render(remote(i18n, '/courses/groups'));
    await screen.findByText('Alice Nováková');
    cleanup();
    owner = { id: 'gone', name: null };
    render(remote(i18n, '/courses/groups/g1'));
    await screen.findByText(shownOwner(t('detail.owner.unknownOwner')));
  });

  it('a group from Moodle names its owner but offers no change', async () => {
    source = 'moodle';
    render(remote(i18n, '/courses/groups/g1'));
    await screen.findByText(shownOwner('Alice Nováková'));
    expect(button()).toBeNull();
  });
});
