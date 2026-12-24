// @vitest-environment jsdom
// #679: adding a member without an answer: no claim of a failure; the group is read again, and what it shows is said.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { showToast } from '@mish/ui/toast';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';

vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = (status: number, code: string) => json({ type: 'about:blank', title: code, status, code }, status);
const erik = { id: 'erik-sub', name: 'Erik Dvořák', login: 'erik' };

type Mode = 'ok' | 'refused' | 'outage' | 'offline' | 'lost';
let mode: Mode;
let members: (typeof erik)[];
/** The group cannot be read. */
let unreadable: boolean;
const group = () => ({
  id: 'g1',
  name: 'Anatomie',
  version: 3,
  source: 'manual',
  memberCount: members.length,
  members,
});
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  if (mode === 'offline') throw new TypeError('Failed to fetch');
  if (url.pathname === '/api/users/students')
    return json(
      url.searchParams.get('q') === 'mnoho'
        ? Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, name: `Mnoho ${i}`, login: `m${i}` }))
        : [erik],
    );
  if ((init?.method ?? 'GET') === 'GET') return unreadable ? problem(503, 'SERVICE_UNAVAILABLE') : json(group());
  if (mode === 'refused') return problem(403, 'NOT_PERMITTED');
  if (mode === 'outage') return problem(503, 'SERVICE_UNAVAILABLE');
  members = init?.method === 'DELETE' ? [] : [erik];
  if (mode === 'lost') throw new TypeError('Failed to fetch');
  return json(group());
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/date-field'), import('@mish/ui/text-field')]);
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`groups:${key}`, options);

describe('the search of students for a group (#724)', () => {
  it('says that there may be more only when it came back full', async () => {
    await i18n.changeLanguage('cs');
    mode = 'ok';
    members = [];
    unreadable = false;
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    const box = await screen.findByRole('searchbox');
    await user.type(box, 'eri');
    await screen.findByRole('button', { name: t('detail.add.addLabel', { name: erik.name }) });
    expect(screen.queryByText(/Hledání vrací nejvýš 20 jmen/)).toBeNull();
    await user.clear(box);
    await user.type(box, 'mnoho');
    expect(await screen.findByText(/Hledání vrací nejvýš 20 jmen/)).toBeTruthy();
  });
});

describe.each(['cs', 'en'])('#679: adding a member, %s', (language) => {
  beforeAll(async () => {
    await i18n.changeLanguage(language);
  });
  beforeEach(() => {
    mode = 'ok';
    members = [];
    unreadable = false;
    fetchSpy.mockClear();
    vi.mocked(showToast).mockClear();
  });
  async function add(next: () => void) {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await user.type(await screen.findByRole('searchbox'), 'eri');
    const button = await screen.findByRole('button', { name: t('detail.add.addLabel', { name: erik.name }) });
    next();
    await user.click(button);
  }
  const said = async () => (await screen.findByRole('alert')).textContent;

  it('a refusal stays a refusal', async () => {
    await add(() => (mode = 'refused'));
    expect(await said()).toBe(i18n.t('errors:NOT_PERMITTED'));
  });
  it('an outage says that the result is not known and that trying again is safe', async () => {
    await add(() => (mode = 'outage'));
    expect(await said()).toBe(`${t('detail.add.unknownResult')}. ${t('left.retrySafe')}`);
  });
  it('offline says that nothing was sent', async () => {
    await add(() => {
      mode = 'offline';
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    });
    expect(await said()).toBe(t('left.offline'));
  });
  it('a lost answer of an add that happened ends as added', async () => {
    await add(() => (mode = 'lost'));
    await waitFor(() =>
      expect(vi.mocked(showToast)).toHaveBeenCalledWith({ tone: 'success', title: t('detail.add.done') }),
    );
    expect(await screen.findByText(t('detail.add.already'))).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  async function remove(next: () => void) {
    members = [erik];
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await user.click(await screen.findByRole('button', { name: t('detail.members.removeLabel', { name: erik.name }) }));
    const dialog = await screen.findByRole('alertdialog');
    next();
    await user.click(within(dialog).getByRole('button', { name: t('detail.members.removeConfirm') }));
  }
  const removeUnknown = () => `${t('detail.members.removeUnknown')}. ${t('left.checkState')}`;
  const removed = async () => {
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(vi.mocked(showToast)).toHaveBeenCalledWith({ tone: 'success', title: t('detail.members.removed') });
    expect(await screen.findByText(t('detail.members.empty'))).toBeTruthy();
  };

  it('removing: a lost answer of a removal that happened ends as removed', async () => {
    await remove(() => (mode = 'lost'));
    await removed();
  });
  it('removing: an outage says that the result is not known', async () => {
    await remove(() => (mode = 'outage'));
    expect(await said()).toBe(removeUnknown());
  });
  it('removing: a lost answer with a group that cannot be read is not said as removed', async () => {
    await remove(() => {
      mode = 'lost';
      unreadable = true;
    });
    expect(await said()).toBe(removeUnknown());
    expect(vi.mocked(showToast)).not.toHaveBeenCalled();
  });
  it('removing: offline sends nothing and says so', async () => {
    await remove(() => {
      mode = 'offline';
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    });
    expect(await said()).toBe(t('left.offline'));
    expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(0);
  });
});
