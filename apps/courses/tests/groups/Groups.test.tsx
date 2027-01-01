// @vitest-environment jsdom
// Group management (V11-8, #120; R60–R62, CRS-014…019): the listing, founding, the detail with members (search from
// 3 characters, add, remove with a dialog, GROUP_FULL), the join code (shown once, copy, off) and the empty, loading
// and error states.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { Router } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import type { I18n } from '@mish/i18n';
import { LEAVE_GUARD_CHECK_EVENT } from '@mish/ui/leave-guard';
import { showToast } from '@mish/ui/toast';
import { currentLocation, goTo, loadI18n, remote, testQueryClient, browserRemote, browserStep } from '../render';
import { fakeAuth, tokensFor } from '../auth';
import { heldWrites } from '../heldWrites';

// #234: the toast entry is a light stand-in that loads the queue on the first toast; the notice is judged by the call.
vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  json({ type: 'about:blank', title: code, status, code, ...extra }, status);

interface Member {
  id: string;
  name: string | null;
  login: string | null;
}
let members: Member[];
let joinCode: null | { validFrom: string | null; validTo: string; active: boolean; created: string };
let listStatus = 200;
/** #524: this many creates are committed but their answers are lost. */
let lostCreates = 0;
let removeFails = false;
let searchResults: Member[] | null = null;
let groupStatus = 200;
/** When set, reading the group waits for it (the member list reloads late). */
let groupGate: Promise<void> | null = null;
let addAnswer: () => Response;
let putAnswer: () => Response;
let serverName = 'Anatomie 1. ročník';
let serverDescription: string | null = null;
let serverVersion = 3;
let serverSource = 'manual';
const group = () => ({
  id: 'g1',
  name: serverName,
  description: serverDescription,
  version: serverVersion,
  source: serverSource,
  ownerId: 'alice-sub',
  memberCount: members.length,
  members,
  joinCode,
});
const bart: Member = { id: 'bart-sub', name: 'Bart Novák', login: 'bart' };
const studentQueries: string[] = [];
let listed: unknown[];
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  const key = `${method} ${url.pathname}`;
  if (key === 'GET /api/groups')
    return listStatus === 200
      ? json({ total: listed.length, page: 0, elements: listed })
      : problem(listStatus, 'INTERNAL_ERROR');
  if (key === 'POST /api/groups' && lostCreates > 0) {
    lostCreates--;
    throw new TypeError('Failed to fetch');
  }
  if (key === 'POST /api/groups')
    return json({ id: 'g1', ...JSON.parse(String(init?.body)), version: 1, source: 'manual' }, 201);
  // #584: a second group, to move to while a request of the first one runs.
  if (key === 'GET /api/groups/g2') return json({ ...group(), id: 'g2', name: 'Fyziologie' });
  if (key === 'GET /api/groups/g1' && groupGate) await groupGate;
  if (key === 'GET /api/groups/g1') return groupStatus === 200 ? json(group()) : problem(groupStatus, 'NOT_FOUND');
  if (key === 'PUT /api/groups/g1') return putAnswer();
  if (key === 'DELETE /api/groups/g1') return new Response(null, { status: 204 });
  if (key === 'POST /api/groups/g1/members') return addAnswer();
  if (method === 'DELETE' && url.pathname.startsWith('/api/groups/g1/members/')) {
    const id = url.pathname.split('/').pop();
    if (removeFails) return problem(503, 'SERVICE_UNAVAILABLE');
    members = members.filter((m) => m.id !== id);
    return new Response(null, { status: 204 });
  }
  if (key === 'POST /api/groups/g1/join-code') {
    const body = JSON.parse(String(init?.body)) as { validFrom?: string; validTo: string };
    joinCode = {
      validFrom: body.validFrom ?? null,
      validTo: body.validTo,
      active: true,
      created: '2026-12-01T10:00:00Z',
    };
    return json({ ...joinCode, code: 'ABCD2345' }, 201);
  }
  if (key === 'DELETE /api/groups/g1/join-code') {
    joinCode = null;
    return new Response(null, { status: 204 });
  }
  if (key === 'GET /api/users/students') {
    studentQueries.push(url.searchParams.get('q') ?? '');
    // users.yaml `q` maxLength 100 (apps/api queryText(100)): a longer one is refused.
    if ((url.searchParams.get('q') ?? '').length > 100) return problem(400, 'REQUEST_INVALID');
    return json(searchResults ?? [bart, { id: 'erik-sub', name: 'Erik Dvořák', login: 'erik' }]);
  }
  return problem(404, 'NOT_FOUND');
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/date-field'), import('@mish/ui/text-field')]);
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
beforeEach(() => {
  members = [bart];
  serverName = 'Anatomie 1. ročník';
  serverDescription = null;
  serverVersion = 3;
  serverSource = 'manual';
  joinCode = null;
  listStatus = 200;
  lostCreates = 0;
  removeFails = false;
  searchResults = null;
  groupStatus = 200;
  groupGate = null;
  studentQueries.length = 0;
  listed = [{ id: 'g1', name: 'Anatomie 1. ročník', source: 'manual', memberCount: 1, version: 3 }];
  addAnswer = () => {
    members = [...members, { id: 'erik-sub', name: 'Erik Dvořák', login: 'erik' }];
    return json(group());
  };
  putAnswer = () => json(group());
  fetchSpy.mockClear();
});
const usualFetch = fetchSpy.getMockImplementation()!;
afterEach(() => {
  cleanup();
  fetchSpy.mockImplementation(usualFetch);
});
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`groups:${key}`, options);
const calls = (method: string, path?: string) =>
  fetchSpy.mock.calls.filter(([u, init]) => (init?.method ?? 'GET') === method && (!path || String(u).includes(path)));

describe('CRS-043: the owner of a group is the admin’s business', () => {
  it('a teacher sees neither the owner nor "Změnit vlastníka"', async () => {
    render(remote(i18n, '/courses/groups/g1'));
    await screen.findByRole('heading', { name: t('detail.members.title') });
    expect(screen.queryByRole('button', { name: t('detail.owner.button') })).toBeNull();
    expect(screen.queryByText(t('detail.owner.current', { owner: t('detail.owner.unknownOwner') }))).toBeNull();
  });
});

describe('#638: the form of a new group asks before it is left (NAV-006)', () => {
  const unload = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const write = async (label: string) => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups'));
    await user.click((await screen.findAllByRole('button', { name: t('list.create.open') }))[0]!);
    await user.type(await screen.findByRole('textbox', { name: (name) => name.startsWith(t(label)) }), 'Anatomie');
    return user;
  };

  /** The page's link, behind the dialog. */
  const back = () => screen.getByRole('link', { name: t('list.back'), hidden: true });

  it.each(['list.create.name', 'list.create.description'])(
    'text in "%s": a link and closing the tab ask; "Zůstat" keeps it, leaving goes',
    async (label) => {
      const user = await write(label);
      expect(unload()).toBe(true);
      fireEvent.click(back());
      const dialog = await screen.findByRole('alertdialog', { name: t('list.leave.title') });
      expect(currentLocation()).toBe('/courses/groups');
      await user.click(within(dialog).getByRole('button', { name: t('list.leave.stay') }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      fireEvent.click(back());
      await user.click(await screen.findByRole('button', { name: t('list.leave.leave') }));
      await waitFor(() => expect(currentLocation()).toBe('/courses'));
    },
  );

  it('"Zrušit" with something typed asks too; "Zůstat" keeps it, leaving closes the form', async () => {
    const user = await write('list.create.name');
    const cancel = () => user.click(screen.getByRole('button', { name: t('list.create.cancel') }));
    await cancel();
    const dialog = await screen.findByRole('alertdialog', { name: t('list.leave.title') });
    await user.click(within(dialog).getByRole('button', { name: t('list.leave.stay') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(
      screen.getByRole<HTMLInputElement>('textbox', { name: (n) => n.startsWith(t('list.create.name')) }).value,
    ).toBe('Anatomie');
    await cancel();
    await user.click(await screen.findByRole('button', { name: t('list.leave.leave') }));
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(currentLocation()).toBe('/courses/groups');
    expect(unload()).toBe(false);
  });

  it('a step elsewhere while the question of "Zrušit" is open: leaving goes there', async () => {
    const user = await write('list.create.name');
    const link = back();
    await user.click(screen.getByRole('button', { name: t('list.create.cancel') }));
    await screen.findByRole('alertdialog', { name: t('list.leave.title') });
    fireEvent.click(link);
    await user.click(await screen.findByRole('button', { name: t('list.leave.leave') }));
    await waitFor(() => expect(currentLocation()).toBe('/courses'));
  });

  it('nothing typed: "Zrušit" closes the form without asking', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups'));
    await user.click((await screen.findAllByRole('button', { name: t('list.create.open') }))[0]!);
    await user.click(screen.getByRole('button', { name: t('list.create.cancel') }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await user.click(screen.getByRole('link', { name: t('list.back') }));
    await waitFor(() => expect(currentLocation()).toBe('/courses'));
  });

  it('#715: while the create runs, leaving asks', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'POST') await gate;
      return usualFetch(input, init);
    });
    const user = await write('list.create.name');
    await user.click(screen.getByRole('button', { name: t('list.create.submit') }));
    expect(unload()).toBe(true);
    fireEvent.click(back());
    expect(await screen.findByRole('alertdialog', { name: i18n.t('common:save.leave.title') })).toBeTruthy();
    await act(async () => release());
  });

  it('a founded group goes to its page without asking', async () => {
    const user = await write('list.create.name');
    await user.click(screen.getByRole('button', { name: t('list.create.submit') }));
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups/g1'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('#863: a new group is founded in a dialog over the list', () => {
  const opener = () => screen.findByRole('button', { name: t('list.create.open') });
  const dialog = () => screen.queryByRole('dialog', { name: t('list.create.title') });
  const name = () =>
    screen.getByRole<HTMLInputElement>('textbox', { name: (n) => n.startsWith(t('list.create.name')) });
  const open = async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups'));
    const button = await opener();
    await user.click(button);
    await screen.findByRole('dialog', { name: t('list.create.title') });
    return { user, button };
  };

  it('starts on the name; Escape with nothing typed closes it and the keyboard goes back', async () => {
    const { user, button } = await open();
    expect(document.activeElement).toBe(name());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(dialog()).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it.each(['{Escape}', 'close'])('%s asks when something is typed', async (way) => {
    const { user } = await open();
    await user.keyboard('Anatomie');
    if (way === 'close') await user.click(screen.getByRole('button', { name: t('list.create.close') }));
    else await user.keyboard(way);
    const question = await screen.findByRole('alertdialog', { name: t('list.leave.title') });
    await user.click(within(question).getByRole('button', { name: t('list.leave.stay') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(name().value).toBe('Anatomie');
  });

  it('its form sends it, and nothing closes it while the group is created', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'POST') await gate;
      return usualFetch(input, init);
    });
    const { user } = await open();
    await user.keyboard('Anatomie');
    // The submit button is the form's own, so Enter in a field sends it (user-event looks only inside the form; a real
    // browser presses Enter in e2e/specs/groups-layout.spec.ts).
    const form = name().closest('form')!;
    expect(screen.getByRole('button', { name: t('list.create.submit') }).getAttribute('form')).toBe(form.id);
    fireEvent.submit(form);
    await waitFor(() => expect(calls('POST', '/api/groups')).toHaveLength(1));
    await user.keyboard('{Escape}');
    const close = screen.getByRole<HTMLButtonElement>('button', { name: t('list.create.close') });
    expect(close.disabled).toBe(true);
    await user.click(close);
    expect(dialog()).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await act(async () => release());
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups/g1'));
  });
});

describe('the listing', () => {
  it("lists the teacher's groups with their member counts and links to each", async () => {
    render(remote(i18n, '/courses/groups'));
    const list = await screen.findByRole('list', { name: t('list.listLabel') });
    expect(within(list).getByRole('link', { name: 'Anatomie 1. ročník' }).getAttribute('href')).toBe(
      '/courses/groups/g1',
    );
    const [row] = within(list).getAllByRole('listitem');
    expect(within(row!).getByText(t('list.meta.members', { count: 1 }))).toBeTruthy();
    expect(within(row!).getByText(t('list.source.manual'))).toBeTruthy();
  });

  it('#665: shows the description of a group that has one', async () => {
    listed = [{ id: 'g1', name: 'Anatomie', description: 'Kruh 3, pondělí', source: 'manual', memberCount: 1 }];
    render(remote(i18n, '/courses/groups'));
    const list = await screen.findByRole('list', { name: t('list.listLabel') });
    expect(within(list).getByText('Kruh 3, pondělí')).toBeTruthy();
  });

  it('shows an empty state that offers founding the first group', async () => {
    listed = [];
    render(remote(i18n, '/courses/groups'));
    expect(await screen.findByText(t('list.empty.title'))).toBeTruthy();
  });

  it('shows an error with a retry', async () => {
    listStatus = 500;
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups'));
    expect(await screen.findByText(t('list.error'))).toBeTruthy();
    listStatus = 200;
    await user.click(screen.getByRole('button', { name: t('list.retry') }));
    expect(await screen.findByRole('list', { name: t('list.listLabel') })).toBeTruthy();
  });

  it('founds a group (name required) and opens it', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups'));
    await user.click(await screen.findByRole('button', { name: t('list.create.open') }));
    await user.click(screen.getByRole('button', { name: t('list.create.submit') }));
    expect(await screen.findByText(t('list.create.required'))).toBeTruthy();
    expect(calls('POST', '/api/groups')).toHaveLength(0);
    await user.type(screen.getByLabelText(new RegExp(t('list.create.name'))), '  Kroužek  ');
    await user.click(screen.getByRole('button', { name: t('list.create.submit') }));
    await waitFor(() => expect(calls('POST', '/api/groups')).toHaveLength(1));
    expect(JSON.parse(String(calls('POST')[0]![1]?.body))).toEqual({ name: 'Kroužek' });
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups/g1'));
  });

  // #676: signing out asks every form on the page; a link does not (the listing has no leave dialog).
  it('a typed new group counts as unsaved until it is cancelled or created, typed by keyboard', async () => {
    const unsaved = () => !window.dispatchEvent(new Event(LEAVE_GUARD_CHECK_EVENT, { cancelable: true }));
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups'));
    (await screen.findByRole('button', { name: t('list.create.open') })).focus();
    await user.keyboard('{Enter}');
    expect(unsaved()).toBe(false);
    await user.click(await screen.findByLabelText(t('list.create.description')));
    await user.keyboard('Popis');
    expect(unsaved()).toBe(true);
    await user.click(screen.getByRole('button', { name: t('list.create.cancel') }));
    await user.click(await screen.findByRole('button', { name: t('list.leave.leave') }));
    expect(unsaved()).toBe(false);
    await user.click(screen.getByRole('button', { name: t('list.create.open') }));
    await user.click(screen.getByLabelText(new RegExp(t('list.create.name'))));
    await user.keyboard('Kroužek');
    expect(unsaved()).toBe(true);
    await user.click(screen.getByRole('button', { name: t('list.create.submit') }));
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups/g1'));
    expect(unsaved()).toBe(false);
  });

  it('the fields take no typing while the group is created: nothing typed there is lost', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'POST') await gate;
      return usualFetch(input, init);
    });
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups'));
    await user.click(await screen.findByRole('button', { name: t('list.create.open') }));
    const name = screen.getByLabelText<HTMLInputElement>(new RegExp(t('list.create.name')));
    const description = screen.getByLabelText<HTMLInputElement>(t('list.create.description'));
    await user.type(name, 'Kroužek');
    await user.click(screen.getByRole('button', { name: t('list.create.submit') }));
    await user.type(name, ' 2');
    await user.type(description, 'Popis');
    expect([name.value, description.value]).toEqual(['Kroužek', '']);
    expect([name.readOnly, description.readOnly]).toEqual([true, true]);
    // A reload would drop the request.
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
    await act(async () => release());
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups/g1'));
  });

  it('#524, #646: one Idempotency-Key until the create is answered, also for a changed name; new for the next one', async () => {
    const user = userEvent.setup();
    const fill = async (name: string) => {
      render(remote(i18n, '/courses/groups'));
      await user.click(await screen.findByRole('button', { name: t('list.create.open') }));
      await user.type(screen.getByLabelText(new RegExp(t('list.create.name'))), name);
    };
    const submit = async (count: number) => {
      await user.click(await screen.findByRole('button', { name: t('list.create.submit') }));
      await waitFor(() => expect(calls('POST', '/api/groups')).toHaveLength(count));
    };
    const keys = () => calls('POST', '/api/groups').map(([, i]) => new Headers(i?.headers).get('Idempotency-Key'));
    lostCreates = 2;
    await fill('Kroužek');
    await submit(1);
    await screen.findByRole('alert');
    await submit(2);
    expect(keys()[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys()[1]).toBe(keys()[0]);
    await user.type(screen.getByLabelText(new RegExp(t('list.create.name'))), ' B');
    await submit(3);
    expect(keys()[2]).toBe(keys()[0]);
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups/g1'));
    cleanup();
    // The same name on purpose: a second group, so a new key.
    await fill('Kroužek B');
    await submit(4);
    expect(keys()[3]).not.toBe(keys()[2]);
  });
});

describe('the detail', () => {
  // While the code of the group's page is loading, this page stays, and Back gives it back to the user (#763).
  it('#763: a created group closes its form, so that Back before its page came cannot create it again', async () => {
    const user = userEvent.setup();
    const push = vi.fn();
    // A router whose address does not move: the next page is still on its way.
    const navigator = { createHref: String, go: vi.fn(), push, replace: push };
    const Stalled = ({ children }: { children: ReactNode }) => (
      <Router location="/courses/groups" navigator={navigator}>
        {children}
      </Router>
    );
    render(remote(i18n, '/courses/groups', undefined, Stalled));
    await user.click(await screen.findByRole('button', { name: t('list.create.open') }));
    await user.type(screen.getByLabelText(new RegExp(t('list.create.name'))), 'Kroužek');
    await user.click(screen.getByRole('button', { name: t('list.create.submit') }));
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(await screen.findByRole('button', { name: t('list.create.open') })).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('#764: a group just created whose page cannot be read says that it is saved', async () => {
    const user = userEvent.setup();
    groupStatus = 500;
    render(remote(i18n, '/courses/groups'));
    await user.click(await screen.findByRole('button', { name: t('list.create.open') }));
    await user.type(screen.getByLabelText(new RegExp(t('list.create.name'))), 'Kroužek');
    await user.click(screen.getByRole('button', { name: t('list.create.submit') }));
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups/g1'));
    expect(await screen.findByText(t('detail.savedUnread'))).toBeTruthy();
    cleanup();
    // Opened any other way, nothing was saved just now.
    render(remote(i18n, '/courses/groups/g1'));
    await screen.findByRole('heading', { name: t('detail.errorTitle') });
    expect(screen.queryByText(t('detail.savedUnread'))).toBeNull();
  });

  it('shows members with their login and the code state; a foreign or deleted group is the missing page', async () => {
    render(remote(i18n, '/courses/groups/g1'));
    const list = await screen.findByRole('list', { name: t('detail.members.list') });
    expect(list.textContent).toContain('Bart Novák');
    expect(list.textContent).toContain(t('detail.members.login', { login: 'bart' }));
    expect(screen.getByText(t('detail.code.none'))).toBeTruthy();
    cleanup();
    groupStatus = 404;
    render(remote(i18n, '/courses/groups/g1'));
    expect(await screen.findByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') })).toBeTruthy();
  });

  it('removes a member only after the dialog, and says what they lose', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await user.click(
      await screen.findByRole('button', { name: t('detail.members.removeLabel', { name: 'Bart Novák' }) }),
    );
    const dialog = await screen.findByRole('alertdialog', { name: t('detail.members.removeTitle') });
    expect(dialog.textContent).toContain(t('detail.members.removeText', { name: 'Bart Novák' }));
    expect(calls('DELETE')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: t('detail.members.removeConfirm') }));
    await waitFor(() => expect(calls('DELETE', '/members/bart-sub')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  describe('#437 after a removal the keyboard stays in the section', () => {
    const erik: Member = { id: 'erik-sub', name: 'Erik Dvořák', login: 'erik' };
    const cyril: Member = { id: 'cyril-sub', name: 'Cyril Malý', login: 'cyril' };
    const removeButton = (name: string) =>
      screen.findByRole('button', { name: t('detail.members.removeLabel', { name }) });
    const removeAndConfirm = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
      await user.click(await removeButton(name));
      const dialog = await screen.findByRole('alertdialog', { name: t('detail.members.removeTitle') });
      await user.click(within(dialog).getByRole('button', { name: t('detail.members.removeConfirm') }));
      return dialog;
    };

    it('the middle of three: focus goes to the "Odebrat" of the member now in its place', async () => {
      members = [bart, erik, cyril];
      const user = userEvent.setup();
      render(remote(i18n, '/courses/groups/g1'));
      await removeAndConfirm(user, 'Erik Dvořák');
      await waitFor(() => expect(calls('DELETE', '/members/erik-sub')).toHaveLength(1));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      const next = await removeButton('Cyril Malý');
      await waitFor(() => expect(document.activeElement).toBe(next));
    });

    it('the last of three: focus goes to the one above', async () => {
      members = [bart, erik, cyril];
      const user = userEvent.setup();
      render(remote(i18n, '/courses/groups/g1'));
      await removeAndConfirm(user, 'Cyril Malý');
      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: t('detail.members.removeLabel', { name: 'Cyril Malý' }) }),
        ).toBeNull(),
      );
      const above = await removeButton('Erik Dvořák');
      await waitFor(() => expect(document.activeElement).toBe(above));
    });

    it('the only one: focus goes to the student search of "Přidat studenty"', async () => {
      const user = userEvent.setup();
      render(remote(i18n, '/courses/groups/g1'));
      await removeAndConfirm(user, 'Bart Novák');
      expect(await screen.findByText(t('detail.members.empty'))).toBeTruthy();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(t('detail.add.label'))));
    });

    it('the first of three: focus goes to the "Odebrat" of the new first member', async () => {
      members = [bart, erik, cyril];
      const user = userEvent.setup();
      render(remote(i18n, '/courses/groups/g1'));
      await removeAndConfirm(user, 'Bart Novák');
      await waitFor(() => expect(calls('DELETE', '/members/bart-sub')).toHaveLength(1));
      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: t('detail.members.removeLabel', { name: 'Bart Novák' }) }),
        ).toBeNull(),
      );
      const first = await removeButton('Erik Dvořák');
      await waitFor(() => expect(document.activeElement).toBe(first));
    });

    it('a later change of the members (a student added) does not pull the focus back to the list', async () => {
      const dana: Member = { id: 'dana-sub', name: 'Dana Krátká', login: 'dana' };
      members = [bart, erik, cyril];
      searchResults = [dana];
      addAnswer = () => {
        members = [...members, dana];
        return json(group());
      };
      const user = userEvent.setup();
      render(remote(i18n, '/courses/groups/g1'));
      await removeAndConfirm(user, 'Erik Dvořák');
      const next = await removeButton('Cyril Malý');
      await waitFor(() => expect(document.activeElement).toBe(next));
      const field = screen.getByLabelText(t('detail.add.label'));
      await user.type(field, 'dan');
      await user.click(await screen.findByRole('button', { name: t('detail.add.addLabel', { name: 'Dana Krátká' }) }));
      await removeButton('Dana Krátká');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(document.activeElement).not.toBe(next);
    });

    it('cancelling returns the focus to the "Odebrat" that opened the dialog', async () => {
      members = [bart, erik, cyril];
      const user = userEvent.setup();
      render(remote(i18n, '/courses/groups/g1'));
      const opener = await removeButton('Erik Dvořák');
      await user.click(opener);
      const dialog = await screen.findByRole('alertdialog', { name: t('detail.members.removeTitle') });
      await user.click(within(dialog).getByRole('button', { name: t('detail.members.removeCancel') }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(opener));
      expect(calls('DELETE')).toHaveLength(0);
    });

    it('a failed removal keeps the dialog with the error and the focus in it; cancelling returns it to the opener', async () => {
      members = [bart, erik, cyril];
      removeFails = true;
      const user = userEvent.setup();
      render(remote(i18n, '/courses/groups/g1'));
      const opener = await removeButton('Erik Dvořák');
      const dialog = await removeAndConfirm(user, 'Erik Dvořák');
      expect(await within(dialog).findByRole('alert')).toBeTruthy();
      expect(dialog.contains(document.activeElement)).toBe(true);
      await user.click(within(dialog).getByRole('button', { name: t('detail.members.removeCancel') }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(opener));
    });
  });

  it('searches students only from 3 characters, offers the not-yet-members, and adds one by id', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    const field = await screen.findByLabelText(t('detail.add.label'));
    await user.type(field, 'er');
    expect(await screen.findByText(t('detail.add.short'))).toBeTruthy();
    expect(studentQueries).toHaveLength(0);
    await user.type(field, 'i');
    const results = await screen.findByRole('list', { name: t('detail.add.results') });
    expect(studentQueries).toEqual(['eri']);
    // Bart is a member already: no button for him, a note instead.
    expect(within(results).getByText(t('detail.add.already'))).toBeTruthy();
    await user.click(within(results).getByRole('button', { name: t('detail.add.addLabel', { name: 'Erik Dvořák' }) }));
    await waitFor(() => expect(calls('POST', '/members')).toHaveLength(1));
    expect(JSON.parse(String(calls('POST', '/members')[0]![1]?.body))).toEqual({ userIds: ['erik-sub'] });
    expect(await screen.findByRole('list', { name: t('detail.members.list') })).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText(/Erik Dvořák/).length).toBeGreaterThan(0));
  });

  it('#415 a pasted text over 100 asks once for its whole words up to 100, silently; the field keeps it', async () => {
    const user = userEvent.setup();
    // 89 + 1 + 14 = 104 characters; a hard cut at 100 would end inside the last word.
    const nineWords = Array.from({ length: 9 }, () => 'abcdefghi').join(' ');
    render(remote(i18n, '/courses/groups/g1'));
    const field = await screen.findByLabelText<HTMLInputElement>(t('detail.add.label'));
    await user.click(field);
    await user.paste(`${nineWords} abcdefghijklmn`);
    const results = await screen.findByRole('list', { name: t('detail.add.results') });
    expect(studentQueries).toEqual([nineWords]);
    expect(field.value).toBe(`${nineWords} abcdefghijklmn`);
    expect(
      within(results).getByRole('button', { name: t('detail.add.addLabel', { name: 'Erik Dvořák' }) }),
    ).toBeTruthy();
    expect(screen.queryByText(i18n.t('common:searchNotice.shortened', { max: 100 }))).toBeNull();
  });

  it('a full group (422 GROUP_FULL) says so', async () => {
    addAnswer = () => problem(422, 'GROUP_FULL', { params: { maxMembers: 2000 } });
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await user.type(await screen.findByLabelText(t('detail.add.label')), 'eri');
    await user.click(await screen.findByRole('button', { name: t('detail.add.addLabel', { name: 'Erik Dvořák' }) }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      i18n.t('errors:GROUP_FULL', { maxMembers: 2000, hasParams: 'other' }),
    );
  });

  it("a version conflict reloads the group into the fields, so saving again sends the other editor's version, not a silent overwrite", async () => {
    putAnswer = () => {
      // The other editor saved first: the server now has their name and version 4.
      serverName = 'Název od kolegy';
      serverVersion = 4;
      return json(
        { type: 'about:blank', title: 'x', status: 409, code: 'VERSION_CONFLICT', params: { savedByName: 'Dana' } },
        409,
      );
    };
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    const field = await screen.findByLabelText(new RegExp(t('detail.edit.name')));
    await user.click(screen.getByRole('button', { name: t('detail.edit.submit') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('detail.edit.conflict.title') });
    expect(within(dialog).getByText(t('detail.edit.conflict.text', { who: 'named', name: 'Dana' }))).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: t('detail.edit.conflict.back') }));
    expect(JSON.parse(String(calls('PUT')[0]![1]?.body))).toMatchObject({ name: 'Anatomie 1. ročník', version: 3 });
    await waitFor(() => expect((field as HTMLInputElement).value).toBe('Název od kolegy'));
    putAnswer = () => json(group());
    await user.click(screen.getByRole('button', { name: t('detail.edit.submit') }));
    await waitFor(() => expect(calls('PUT')).toHaveLength(2));
    expect(JSON.parse(String(calls('PUT')[1]![1]?.body))).toMatchObject({ name: 'Název od kolegy', version: 4 });
  });

  it('a 500 on renaming says the fault is ours and that it is not known whether it was saved (#723)', async () => {
    putAnswer = () => problem(500, 'INTERNAL_ERROR');
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await screen.findByLabelText(new RegExp(t('detail.edit.name')));
    await user.click(screen.getByRole('button', { name: t('detail.edit.submit') }));
    expect((await screen.findByRole('alert')).textContent).toBe(i18n.t('common:saveServerFault'));
  });

  it('a student who is no longer a known user (USER_UNKNOWN) gets its own text, not the generic validation one', async () => {
    addAnswer = () =>
      json(
        {
          type: 'about:blank',
          title: 'x',
          status: 422,
          code: 'VALIDATION_FAILED',
          errors: [{ pointer: '/userIds/0', code: 'USER_UNKNOWN' }],
        },
        422,
      );
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await user.type(await screen.findByLabelText(t('detail.add.label')), 'eri');
    await user.click(await screen.findByRole('button', { name: t('detail.add.addLabel', { name: 'Erik Dvořák' }) }));
    expect((await screen.findByRole('alert')).textContent).toBe(t('detail.add.unknown'));
  });

  it('deletes the group after the warning dialog and returns to the listing', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await user.click(await screen.findByRole('button', { name: t('detail.delete.button') }));
    const dialog = await screen.findByRole('alertdialog', { name: /^Smazat skupinu „.+“\?$/ });
    expect(calls('DELETE')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: t('detail.delete.confirm') }));
    await waitFor(() => expect(calls('DELETE', '/api/groups/g1')).toHaveLength(1));
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups'));
  });
});

describe('#665: the order of the group page', () => {
  const headings = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
  const follows = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

  it('name and description, code, members (adding above the list), deleting last', async () => {
    render(remote(i18n, '/courses/groups/g1'));
    const list = await screen.findByRole('list', { name: t('detail.members.list') });
    expect(headings()).toEqual([t('detail.edit.title'), t('detail.code.title'), t('detail.members.title')]);
    expect(follows(screen.getByLabelText(t('detail.add.label')), list)).toBe(true);
    const remove = screen.getByRole('button', { name: t('detail.delete.button') });
    expect(follows(list, remove)).toBe(true);
    expect(remove.closest('form')).toBeNull();
  });

  it('a group from Moodle: members and its description, nothing to change (CRS-020)', async () => {
    serverSource = 'moodle';
    serverDescription = 'Kurz ANA1';
    render(remote(i18n, '/courses/groups/g1'));
    await screen.findByRole('list', { name: t('detail.members.list') });
    expect(headings()).toEqual([t('detail.members.title')]);
    expect(screen.getByText('Kurz ANA1')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('link', { name: t('detail.backToList') })).toBeTruthy();
  });
});

describe('#665: a group from Moodle without members', () => {
  it('says so once, and advises neither adding nor a code', async () => {
    serverSource = 'moodle';
    members = [];
    render(remote(i18n, '/courses/groups/g1'));
    expect(await screen.findByText(t('detail.members.emptySynced'))).toBeTruthy();
    expect(screen.queryByText(t('detail.members.empty'))).toBeNull();
    expect(screen.queryByText(t('detail.members.count', { count: 0 }))).toBeNull();
  });
});

describe('the join code', () => {
  const description = (dialog: HTMLElement) =>
    (dialog.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent)
      .join(' ');
  const generate = () => screen.getByRole('button', { name: t('detail.code.generate') });
  const issue = async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await screen.findByLabelText(new RegExp(t('detail.code.to')));
    await user.click(generate());
    const dialog = await screen.findByRole('alertdialog', { name: t('detail.code.issuedTitle') });
    return { user, dialog };
  };
  const gone = async () => {
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.queryByText('ABCD-2345')).toBeNull();
    // #665: the keyboard is back on the button that opened the dialog.
    await waitFor(() => expect(document.activeElement).toBe(generate()));
  };

  it('generates a code with its validity, shows it once in a dialog with a copy button, and turns it off', async () => {
    const { user, dialog } = await issue();
    expect(within(dialog).getByText('ABCD-2345')).toBeTruthy();
    // #665: read with the sentences when the dialog opens.
    await waitFor(() => expect(description(dialog)).toContain('ABCD-2345'));
    expect(dialog.textContent).toContain(t('detail.code.issuedText'));
    expect(dialog.textContent).toContain('Kód platí do');
    // The default "do" is 30 days ahead; only it is sent, the end of that day.
    const body = JSON.parse(String(calls('POST', '/join-code')[0]![1]?.body)) as { validTo: string };
    expect(new Date(body.validTo).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    await user.click(within(dialog).getByRole('button', { name: t('detail.code.copy') }));
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe('ABCD2345'));
    expect(await within(dialog).findByText(t('detail.code.copied'))).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: t('detail.code.done') }));
    await gone();
    // The state shows validity, never the code (the detail does not carry it).
    await screen.findByText(/Kód platí do/);
    await user.click(screen.getByRole('button', { name: t('detail.code.disable') }));
    await waitFor(() => expect(calls('DELETE', '/join-code')).toHaveLength(1));
    expect(await screen.findByText(t('detail.code.none'))).toBeTruthy();
    // The pressed button is gone with the code.
    await waitFor(() => expect(document.activeElement).toBe(generate()));
  });

  it('#665: a press beside the dialog keeps it; Escape closes it and the code is gone', async () => {
    const { user, dialog } = await issue();
    await user.click(document.body.querySelector<HTMLElement>('[data-placement]')!);
    expect(screen.getByRole('alertdialog')).toBe(dialog);
    await user.keyboard('{Escape}');
    await gone();
  });

  it('#665: the close button of the header closes it too', async () => {
    const { user, dialog } = await issue();
    await user.click(within(dialog).getByRole('button', { name: t('detail.code.closeLabel') }));
    await gone();
  });

  describe('#665: leaving while the code is shown asks first', () => {
    const unload = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

    it('closing the tab gets the question of the browser, not once the dialog is closed', async () => {
      const { user, dialog } = await issue();
      expect(unload()).toBe(true);
      await user.click(within(dialog).getByRole('button', { name: t('detail.code.done') }));
      await gone();
      expect(unload()).toBe(false);
    });

    it('Back asks in place of the code; "Zůstat" shows the same code again, leaving goes', async () => {
      // The browser's address is left behind for the tests after this one, which take it for elsewhere.
      onTestFinished(() => window.history.pushState(null, '', '/'));
      const user = userEvent.setup();
      window.history.pushState(null, '', '/courses/groups');
      render(browserRemote(i18n, '/courses/groups/g1'));
      await user.click(await screen.findByRole('button', { name: t('detail.code.generate') }));
      await screen.findByRole('alertdialog', { name: t('detail.code.issuedTitle') });
      await browserStep(-1);
      const question = await screen.findByRole('alertdialog', { name: t('detail.code.leave.title') });
      expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
      expect(question.textContent).toContain(t('detail.code.leave.text'));
      await user.click(within(question).getByRole('button', { name: t('detail.code.leave.stay') }));
      const again = await screen.findByRole('alertdialog', { name: t('detail.code.issuedTitle') });
      expect(within(again).getByText('ABCD-2345')).toBeTruthy();
      await browserStep(-1);
      // The code is dropped with the answer: its dialog does not come back on the way out.
      let back = false;
      const watch = new MutationObserver((changes) => {
        // By what was added: it may be gone again by the time this is told.
        back ||= changes.some((change) =>
          [...change.addedNodes].some((node) => node.textContent?.includes('ABCD-2345')),
        );
      });
      const leave = await screen.findByRole('button', { name: t('detail.code.leave.leave') });
      watch.observe(document.body, { childList: true, subtree: true, characterData: true });
      onTestFinished(() => watch.disconnect());
      await user.click(leave);
      await waitFor(() => expect(window.location.pathname).toBe('/courses/groups'));
      expect(back).toBe(false);
      expect(calls('POST', '/join-code')).toHaveLength(1);
    });

    /** The request of a new code waits until it is let go. */
    const held = () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      fetchSpy.mockImplementation(async (input, init) => {
        if (init?.method === 'POST') await gate;
        return usualFetch(input, init);
      });
      return () => act(async () => release());
    };
    const press = async () => {
      onTestFinished(() => window.history.pushState(null, '', '/'));
      const user = userEvent.setup();
      window.history.pushState(null, '', '/courses/groups');
      render(browserRemote(i18n, '/courses/groups/g1'));
      await user.click(await screen.findByRole('button', { name: t('detail.code.generate') }));
      await waitFor(() => expect(calls('POST', '/join-code')).toHaveLength(1));
      // The request goes out a moment before the guard's effect has run.
      await waitFor(() => expect(unload()).toBe(true));
      return user;
    };

    it('Back while the code is on its way asks too; after "Zůstat" it is shown when it arrives', async () => {
      const release = held();
      const user = await press();
      await browserStep(-1);
      const question = await screen.findByRole('alertdialog', { name: t('detail.code.leave.title') });
      await release();
      expect(screen.queryByText('ABCD-2345')).toBeNull();
      await user.click(within(question).getByRole('button', { name: t('detail.code.leave.stay') }));
      expect(await screen.findByText('ABCD-2345')).toBeTruthy();
      expect(window.location.pathname).toBe('/courses/groups/g1');
    });

    it('a refused request ends the question and the guard', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      fetchSpy.mockImplementation(async (input, init) => {
        if (init?.method !== 'POST') return usualFetch(input, init);
        await gate;
        return problem(403, 'FORBIDDEN');
      });
      await press();
      await browserStep(-1);
      await screen.findByRole('alertdialog', { name: t('detail.code.leave.title') });
      await act(async () => release());
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(unload()).toBe(false);
    });
  });

  it('#665: the focus stays where the author went while the code was being turned off', async () => {
    joinCode = { validFrom: null, validTo: '2030-01-01T00:00:00Z', active: true, created: '2026-12-01T10:00:00Z' };
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    const disable = await screen.findByRole('button', { name: t('detail.code.disable') });
    let release!: () => void;
    groupGate = new Promise<void>((resolve) => (release = resolve));
    await user.click(disable);
    await waitFor(() => expect(calls('DELETE', '/join-code')).toHaveLength(1));
    const name = screen.getByLabelText(new RegExp(t('detail.edit.name')));
    await user.click(name);
    await act(async () => release());
    expect(await screen.findByText(t('detail.code.none'))).toBeTruthy();
    expect(document.activeElement).toBe(name);
  });

  it('#665: a refused clipboard says so and the code stays', async () => {
    const { user, dialog } = await issue();
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new DOMException('NotAllowedError'));
    onTestFinished(() => write.mockRestore());
    await user.click(within(dialog).getByRole('button', { name: t('detail.code.copy') }));
    expect(await within(dialog).findByText(t('detail.code.copyFailed'))).toBeTruthy();
    expect(within(dialog).getByText('ABCD-2345')).toBeTruthy();
  });

  it('asks for "do" and refuses "do" before "od" without a request', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    const to = await screen.findByLabelText(new RegExp(t('detail.code.to')));
    await user.clear(to);
    await user.click(screen.getByRole('button', { name: t('detail.code.generate') }));
    expect(await screen.findByText(t('detail.code.toRequired'))).toBeTruthy();
    await user.type(to, '2030-01-01');
    await user.type(screen.getByLabelText(t('detail.code.from')), '2030-02-01');
    await user.click(screen.getByRole('button', { name: t('detail.code.generate') }));
    expect(await screen.findByText(t('detail.code.order'))).toBeTruthy();
    expect(calls('POST', '/join-code')).toHaveLength(0);
  });
});

describe('#441 after adding a student the keyboard stays in "Přidat studenty"', () => {
  const erik: Member = { id: 'erik-sub', name: 'Erik Dvořák', login: 'erik' };
  const cyril: Member = { id: 'cyril-sub', name: 'Cyril Malý', login: 'cyril' };
  const addButton = (name: string) => screen.findByRole('button', { name: t('detail.add.addLabel', { name }) });
  /** The server adds whoever was sent (the request is recorded before this answer is made). */
  const addSent = () => {
    const [, init] = calls('POST', '/members').at(-1)!;
    const { userIds } = JSON.parse(String(init?.body)) as { userIds: string[] };
    members = [...members, ...(searchResults ?? []).filter((s) => userIds.includes(s.id))];
    return json(group());
  };
  const pressAdd = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    (await addButton(name)).focus();
    await user.keyboard('{Enter}');
  };

  it('a result with another one after it: focus goes to the next "Přidat"', async () => {
    searchResults = [bart, erik, cyril];
    addAnswer = addSent;
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await user.type(await screen.findByLabelText(t('detail.add.label')), 'kdo');
    await pressAdd(user, 'Erik Dvořák');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: t('detail.add.addLabel', { name: 'Erik Dvořák' }) })).toBeNull(),
    );
    const results = screen.getByRole('list', { name: t('detail.add.results') });
    expect(within(results).getAllByText(t('detail.add.already'))).toHaveLength(2);
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(await addButton('Cyril Malý'));
  });

  it('nothing left to add: focus goes to the search field', async () => {
    searchResults = [bart, cyril];
    addAnswer = addSent;
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    const field = await screen.findByLabelText(t('detail.add.label'));
    await user.type(field, 'kdo');
    await pressAdd(user, 'Cyril Malý');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: t('detail.add.addLabel', { name: 'Cyril Malý' }) })).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(field);
  });

  it('a failed add (GROUP_FULL) keeps the focus on its "Přidat" and says why', async () => {
    searchResults = [bart, erik, cyril];
    addAnswer = () => problem(422, 'GROUP_FULL', { params: { maxMembers: 2000 } });
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await user.type(await screen.findByLabelText(t('detail.add.label')), 'kdo');
    const add = await addButton('Erik Dvořák');
    await pressAdd(user, 'Erik Dvořák');
    expect(await screen.findByRole('alert')).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(add);
  });

  it('the next result is a member already: it is skipped, focus goes to the "Přidat" after it', async () => {
    searchResults = [erik, bart, cyril];
    addAnswer = addSent;
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await user.type(await screen.findByLabelText(t('detail.add.label')), 'kdo');
    await pressAdd(user, 'Erik Dvořák');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: t('detail.add.addLabel', { name: 'Erik Dvořák' }) })).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(await addButton('Cyril Malý'));
  });

  it('no later result can be added but an earlier one can: focus wraps to the first "Přidat"', async () => {
    searchResults = [erik, cyril];
    addAnswer = addSent;
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await user.type(await screen.findByLabelText(t('detail.add.label')), 'kdo');
    await pressAdd(user, 'Cyril Malý');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: t('detail.add.addLabel', { name: 'Cyril Malý' }) })).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(await addButton('Erik Dvořák'));
  });

  it('a user who moved on before the members reloaded keeps the focus where they are', async () => {
    searchResults = [bart, erik, cyril];
    addAnswer = addSent;
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    const field = await screen.findByLabelText(t('detail.add.label'));
    await user.type(field, 'kdo');
    let reload: () => void = () => undefined;
    groupGate = new Promise((resolve) => (reload = resolve));
    await pressAdd(user, 'Erik Dvořák');
    await waitFor(() => expect(calls('POST', '/members')).toHaveLength(1));
    field.focus();
    reload();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: t('detail.add.addLabel', { name: 'Erik Dvořák' }) })).toBeNull(),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(field);
  });

  it('an addable result before and after the added one: focus goes to the one after it, not to the first', async () => {
    const anna: Member = { id: 'anna-sub', name: 'Anna Veselá', login: 'anna' };
    searchResults = [anna, erik, cyril];
    addAnswer = addSent;
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await user.type(await screen.findByLabelText(t('detail.add.label')), 'kdo');
    await pressAdd(user, 'Erik Dvořák');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: t('detail.add.addLabel', { name: 'Erik Dvořák' }) })).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(await addButton('Cyril Malý'));
  });
});

describe('a request that ends after the author left the page (#584)', () => {
  const lost = (): Response => {
    throw new TypeError('Failed to fetch');
  };
  const toasts = () => vi.mocked(showToast).mock.calls;
  const create = async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups'));
    await user.click(await screen.findByRole('button', { name: t('list.create.open') }));
    await user.type(screen.getByLabelText(new RegExp(t('list.create.name'))), 'Kroužek');
    await user.click(screen.getByRole('button', { name: t('list.create.submit') }));
  };
  const save = async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await user.click(await screen.findByRole('button', { name: t('detail.edit.submit') }));
  };
  const remove = async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await user.click(await screen.findByRole('button', { name: t('detail.delete.button') }));
    const dialog = await screen.findByRole('alertdialog', { name: /^Smazat skupinu „.+“\?$/ });
    await user.click(within(dialog).getByRole('button', { name: t('detail.delete.confirm') }));
  };
  const G = '/api/groups/g1';
  const anatomy = 'Anatomie 1. ročník';
  const cases: [string, string, string, () => Promise<void>, (() => Response) | null, string, string][] = [
    ['creating', 'POST', '/api/groups', create, null, 'list.create.done', 'Kroužek'],
    ['saving', 'PUT', G, save, null, 'detail.edit.done', anatomy],
    ['deleting', 'DELETE', G, remove, null, 'detail.delete.done', anatomy],
    ['a refused create', 'POST', '/api/groups', create, () => problem(422, 'X'), 'left.notCreated', 'Kroužek'],
    ['a lost create', 'POST', '/api/groups', create, lost, 'left.createUnknown', 'Kroužek'],
    ['a refused save', 'PUT', G, save, () => problem(422, 'X'), 'left.notSaved', anatomy],
    ['a conflicting save', 'PUT', G, save, () => problem(409, 'VERSION_CONFLICT'), 'left.saveConflict', anatomy],
    // The group is read again and is unchanged: nothing was saved (#635).
    ['a lost save', 'PUT', G, save, lost, 'left.notSaved', anatomy],
    ['a refused delete', 'DELETE', G, remove, () => problem(403, 'X'), 'left.notDeleted', anatomy],
    ['a delete met by an outage', 'DELETE', G, remove, () => problem(503, 'X'), 'left.deleteUnknown', anatomy],
  ];

  it.each(cases)('%s: the author stays and a message says it', async (_, method, path, run, reply, key, name) => {
    const real = fetchSpy.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fetchSpy.mockImplementation(async (input, init) => {
      if ((init?.method ?? 'GET') !== method || new URL(String(input), 'https://app').pathname !== path)
        return real(input, init);
      await gate;
      return reply ? reply() : real(input, init);
    });
    try {
      await run();
      await waitFor(() => expect(calls(method, path).length).toBeGreaterThan(0));
      await act(async () => void (await goTo('/courses/new')));
      vi.mocked(showToast).mockClear();
      await act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(currentLocation()).toBe('/courses/new');
      expect(toasts()).toStrictEqual([[{ tone: reply ? 'warning' : 'success', title: t(key), description: name }]]);
    } finally {
      fetchSpy.mockImplementation(real);
    }
  });

  it('a delete that ends on another group moves nobody from it', async () => {
    const real = fetchSpy.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'DELETE') await gate;
      return real(input, init);
    });
    try {
      const user = userEvent.setup();
      // Both groups were read before: going to the other one shows it at once, on the same page component.
      render(remote(i18n, '/courses/groups/g2'));
      await screen.findByRole('heading', { level: 1, name: 'Fyziologie' });
      await act(async () => void (await goTo('/courses/groups/g1')));
      await user.click(await screen.findByRole('button', { name: t('detail.delete.button') }));
      const dialog = await screen.findByRole('alertdialog', { name: /^Smazat skupinu „.+“\?$/ });
      await user.click(within(dialog).getByRole('button', { name: t('detail.delete.confirm') }));
      await act(async () => void (await goTo('/courses/groups/g2')));
      vi.mocked(showToast).mockClear();
      await act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(currentLocation()).toBe('/courses/groups/g2');
      expect(screen.queryByRole('alertdialog')).toBeNull();
    } finally {
      fetchSpy.mockImplementation(real);
    }
  });
});

describe('the version a save sends belongs to the fields it sends (#604)', () => {
  const field = () => screen.getByLabelText<HTMLInputElement>(new RegExp(t('detail.edit.name')));
  const submit = () => screen.getByRole('button', { name: t('detail.edit.submit') });
  const sent = () =>
    calls('PUT', '/api/groups/g1').map(([, i]) => JSON.parse(String(i?.body)) as { name: string; version: number });
  const real = fetchSpy.getMockImplementation()!;
  let release!: () => void;
  let gate: Promise<void> | null;
  // The API's own rule: the save of another version is a conflict, a save raises the version.
  beforeEach(() => {
    gate = null;
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method !== 'PUT') return real(input, init);
      const held = gate;
      gate = null;
      if (held) await held;
      const body = JSON.parse(String(init.body)) as { name: string; description: string | null; version: number };
      if (body.version !== serverVersion) return problem(409, 'VERSION_CONFLICT');
      serverName = body.name;
      serverDescription = body.description;
      serverVersion++;
      return json(group());
    });
  });
  afterEach(() => void fetchSpy.mockImplementation(real));
  const hold = () => (gate = new Promise<void>((resolve) => (release = resolve)));
  const finish = () =>
    act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

  /** Saves a new name, leaves while the request runs and opens the group again. */
  const saveLeaveReopen = async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await user.clear(await screen.findByDisplayValue('Anatomie 1. ročník'));
    await user.type(field(), 'Histologie');
    void hold();
    await user.click(submit());
    await waitFor(() => expect(sent()).toHaveLength(1));
    await act(async () => void (await goTo('/courses/groups')));
    await act(async () => void (await goTo('/courses/groups/g1')));
    expect(field().value).toBe('Anatomie 1. ročník');
    return user;
  };

  it('opened again during a save, the form takes the saved fields with their version', async () => {
    const user = await saveLeaveReopen();
    await finish();
    await waitFor(() => expect(field().value).toBe('Histologie'));
    await user.click(submit());
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]).toMatchObject({ name: 'Histologie', version: 4 });
    expect(serverName).toBe('Histologie');
  });

  const dialog = () => screen.findByRole('alertdialog', { name: t('detail.edit.conflict.title') });
  const inDialog = async (key: string) => within(await dialog()).getByRole('button', { name: t(key) });
  const description = () => screen.getByLabelText<HTMLInputElement>(t('detail.edit.description'));
  const retype = async (user: ReturnType<typeof userEvent.setup>, target: HTMLElement, text: string) => {
    await user.clear(target);
    await user.type(target, text);
  };
  /** The form as it was read, and a way to bring the server's group to it the way a background reload does. */
  const open = async () => {
    const user = userEvent.setup();
    const client = testQueryClient();
    render(remote(i18n, '/courses/groups/g1', client));
    await screen.findByDisplayValue('Anatomie 1. ročník');
    // The query tells the page on the next timer tick.
    const reload = () =>
      act(async () => {
        await client.invalidateQueries();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    return { user, reload };
  };
  /** Someone else saves the group. */
  const theirs = (name: string, text: string | null = serverDescription) => {
    serverName = name;
    serverDescription = text;
    serverVersion++;
  };

  it('text typed in the reopened form stays; saving it is a conflict that keeps it until the author reloads', async () => {
    const user = await saveLeaveReopen();
    await retype(user, field(), 'Fyziologie');
    await finish();
    await screen.findByRole('heading', { level: 1, name: 'Histologie' });
    expect(field().value).toBe('Fyziologie');
    await user.click(submit());
    expect((await dialog()).textContent).toContain(t('detail.edit.conflict.reloadNote'));
    expect(sent()[1]).toMatchObject({ name: 'Fyziologie', version: 3 });
    await user.click(await inDialog('detail.edit.conflict.back'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(field().value).toBe('Fyziologie');
    await waitFor(() => expect(document.activeElement).toBe(submit()));
    // Saved again, it is a conflict again, never an overwrite.
    await user.click(submit());
    await user.click(await inDialog('detail.edit.conflict.reload'));
    await waitFor(() => expect(field().value).toBe('Histologie'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(serverName).toBe('Histologie');
  });

  it('a reload of the stored version that fails says so and keeps the typed text', async () => {
    const { user } = await open();
    await retype(user, field(), 'Fyziologie');
    theirs('Histologie');
    await user.click(submit());
    await dialog();
    // The read the button asks for fails.
    fetchSpy.mockImplementationOnce(async () => problem(503, 'SERVICE_UNAVAILABLE'));
    await user.click(await inDialog('detail.edit.conflict.reload'));
    expect(await within(await dialog()).findByRole('alert')).toBeTruthy();
    expect(field().value).toBe('Fyziologie');
  });

  it.each(['the button', 'Escape'])(
    'going back by %s gives up the load: a late answer does not replace what is typed then',
    async (way) => {
      const { user } = await open();
      await retype(user, field(), 'Fyziologie');
      theirs('Histologie');
      await user.click(submit());
      await dialog();
      let answer!: () => void;
      const gate = new Promise<void>((resolve) => (answer = resolve));
      fetchSpy.mockImplementationOnce(async () => {
        await gate;
        return json(group());
      });
      await user.click(await inDialog('detail.edit.conflict.reload'));
      if (way === 'Escape') await user.keyboard('{Escape}');
      else await user.click(await inDialog('detail.edit.conflict.back'));
      await user.type(field(), ' B');
      await act(async () => {
        answer();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(field().value).toBe('Fyziologie B');
    },
  );

  it('the button that loads the stored version is pending only for its own load', async () => {
    const { user } = await open();
    await retype(user, field(), 'Fyziologie');
    theirs('Histologie');
    // The reload that follows the conflict never ends.
    let release!: () => void;
    groupGate = new Promise<void>((resolve) => (release = resolve));
    await user.click(submit());
    const load = await inDialog('detail.edit.conflict.reload');
    expect(load.getAttribute('data-pending')).toBeNull();
    await user.click(load);
    expect(within(await dialog()).getByRole('progressbar', { name: t('detail.loading') })).toBeTruthy();
    release();
  });

  it('their change of the other field is taken, and the typed one is saved without a conflict', async () => {
    const { user, reload } = await open();
    await user.type(description(), 'Kosti');
    theirs('Histologie');
    await reload();
    await waitFor(() => expect(field().value).toBe('Histologie'));
    expect(description().value).toBe('Kosti');
    await user.click(submit());
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({ name: 'Histologie', description: 'Kosti', version: 4 });
  });

  it.each([
    ['name', field, () => theirs('Histologie')],
    ['description', description, () => theirs(serverName, 'Jejich popis')],
  ])('a %s changed both here and there is never overwritten', async (_, target, change) => {
    const { user, reload } = await open();
    await retype(user, target(), 'Moje');
    change();
    await reload();
    await user.click(submit());
    await dialog();
    expect(sent()[0]).toMatchObject({ version: 3 });
    expect(target().value).toBe('Moje');
  });

  it('typing the stored value is no conflict, before and after the newer version arrives', async () => {
    const { user, reload } = await open();
    await retype(user, field(), 'Histologie');
    theirs('Histologie');
    await reload();
    await user.click(submit());
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({ version: 4 });
    await screen.findByRole('heading', { level: 1, name: 'Histologie' });
    await retype(user, field(), 'Moje');
    theirs('Fyziologie');
    await reload();
    await retype(user, field(), 'Fyziologie');
    await user.click(submit());
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]).toMatchObject({ name: 'Fyziologie', version: 6 });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('a field does not jump when the author types the old value back while a newer version waits', async () => {
    const { user, reload } = await open();
    await user.type(field(), ' A');
    theirs('Histologie');
    await reload();
    await user.type(field(), '{Backspace}{Backspace}');
    expect(field().value).toBe('Anatomie 1. ročník');
  });

  it('the old name typed back during an own save stays, also when a reload sees the save first', async () => {
    const { user, reload } = await open();
    await retype(user, field(), 'Histologie');
    void hold();
    await user.click(submit());
    await waitFor(() => expect(sent()).toHaveLength(1));
    await retype(user, field(), 'Anatomie 1. ročník');
    // The server has stored the save before its answer arrives.
    theirs('Histologie');
    await reload();
    expect(field().value).toBe('Anatomie 1. ročník');
  });

  it('a description typed while a save runs stays', async () => {
    const { user } = await open();
    void hold();
    await user.click(submit());
    await waitFor(() => expect(sent()).toHaveLength(1));
    await user.type(description(), 'Kosti');
    await finish();
    expect(description().value).toBe('Kosti');
  });

  it('a reload that fails after adding a member says so, with a retry; the typed text stays', async () => {
    const { user } = await open();
    await user.type(field(), ' A');
    await user.type(screen.getByLabelText(t('detail.add.label')), 'eri');
    const add = await screen.findByRole('button', { name: t('detail.add.addLabel', { name: 'Erik Dvořák' }) });
    groupStatus = 503;
    await user.click(add);
    const notice = (await screen.findByText(t('detail.stale'))).closest<HTMLElement>('[role="alert"]')!;
    expect(field().value).toBe('Anatomie 1. ročník A');
    groupStatus = 200;
    await user.click(within(notice).getByRole('button', { name: t('detail.retry') }));
    expect(
      await screen.findByRole('button', { name: t('detail.members.removeLabel', { name: 'Erik Dvořák' }) }),
    ).toBeTruthy();
    expect(screen.queryByText(t('detail.stale'))).toBeNull();
    expect(field().value).toBe('Anatomie 1. ročník A');
  });

  it('after its own save a reload that fails does not bring the older version back', async () => {
    const { user } = await open();
    await retype(user, field(), 'Histologie');
    groupStatus = 503;
    await user.click(submit());
    await waitFor(() => expect(sent()).toHaveLength(1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    await retype(user, field(), 'Anatomie 1. ročník');
    await user.click(submit());
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]).toMatchObject({ name: 'Anatomie 1. ročník', version: 4 });
  });

  it('a failed reload in the background keeps the form; a group that is gone does not', async () => {
    const { user, reload } = await open();
    await user.type(field(), ' A');
    groupStatus = 503;
    await reload();
    expect(field().value).toBe('Anatomie 1. ročník A');
    expect(screen.getByText(t('detail.stale'))).toBeTruthy();
    groupStatus = 404;
    await reload();
    expect(await screen.findByText(t('detail.missing'), { exact: false })).toBeTruthy();
  });

  it('a newer version with the same fields is taken, so typed text saves without a conflict', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await screen.findByDisplayValue('Anatomie 1. ročník');
    await user.type(field(), ' A');
    // Another save of the same content; adding a student reloads the group.
    serverVersion = 4;
    await user.type(screen.getByLabelText(t('detail.add.label')), 'eri');
    await user.click(await screen.findByRole('button', { name: t('detail.add.addLabel', { name: 'Erik Dvořák' }) }));
    await screen.findByRole('button', { name: t('detail.members.removeLabel', { name: 'Erik Dvořák' }) });
    expect(field().value).toBe('Anatomie 1. ročník A');
    await user.click(submit());
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({ name: 'Anatomie 1. ročník A', version: 4 });
    expect(await screen.findByDisplayValue('Anatomie 1. ročník A')).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('a second rename in a row sends the version of the first one', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await screen.findByDisplayValue('Anatomie 1. ročník');
    await user.type(field(), ' A');
    await user.click(submit());
    await screen.findByRole('heading', { level: 1, name: 'Anatomie 1. ročník A' });
    await user.type(field(), 'B');
    await user.click(submit());
    await screen.findByRole('heading', { level: 1, name: 'Anatomie 1. ročník AB' });
    expect(sent()[1]).toMatchObject({ name: 'Anatomie 1. ročník AB', version: 4 });
  });

  it('after its own save the form holds the stored name, and what was typed meanwhile', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await screen.findByDisplayValue('Anatomie 1. ročník');
    await user.type(field(), '  ');
    await user.click(submit());
    await waitFor(() => expect(field().value).toBe('Anatomie 1. ročník'));
    void hold();
    await user.click(submit());
    await waitFor(() => expect(sent()).toHaveLength(2));
    await user.type(field(), ' B');
    await finish();
    expect(field().value).toBe('Anatomie 1. ročník B');
    await user.click(submit());
    await waitFor(() => expect(sent()).toHaveLength(3));
    expect(sent()[2]).toMatchObject({ name: 'Anatomie 1. ročník B', version: 5 });
  });
});

describe('the group form and a rate-limited save', () => {
  const description = () => screen.getByLabelText<HTMLInputElement>(t('detail.edit.description'));
  const openForm = async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await screen.findByRole('list', { name: t('detail.members.list') });
    return user;
  };
  const backToList = () => screen.getByRole('link', { name: t('detail.backToList') });
  const leaveDialog = () => screen.queryByRole('alertdialog', { name: t('detail.leave.title') });

  it('a 429 says the server is busy and keeps what was typed', async () => {
    putAnswer = () => new Response(null, { status: 429 });
    const user = await openForm();
    await user.type(description(), 'Nový popis');
    await user.click(screen.getByRole('button', { name: t('detail.edit.submit') }));
    expect(await screen.findByText(i18n.t('common:serverBusy'))).toBeTruthy();
    expect(description().value).toBe('Nový popis');
  });

  it('leaving with unsaved changes asks first: stay keeps them, leave goes', async () => {
    const user = await openForm();
    await user.type(description(), 'Nový popis');
    await user.click(backToList());
    const dialog = await screen.findByRole('alertdialog', { name: t('detail.leave.title') });
    await user.click(within(dialog).getByRole('button', { name: t('detail.leave.stay') }));
    expect(currentLocation()).toBe('/courses/groups/g1');
    expect(description().value).toBe('Nový popis');
    await user.click(backToList());
    await user.click(await screen.findByRole('button', { name: t('detail.leave.leave') }));
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups'));
  });

  it('does not ask without changes', async () => {
    const user = await openForm();
    await user.click(backToList());
    expect(leaveDialog()).toBeNull();
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups'));
  });

  it('does not ask after a save', async () => {
    putAnswer = () => {
      serverDescription = 'Nový popis';
      serverVersion++;
      return json(group());
    };
    const user = await openForm();
    await user.type(description(), 'Nový popis ');
    await user.click(screen.getByRole('button', { name: t('detail.edit.submit') }));
    await waitFor(() => expect(showToast).toHaveBeenCalled());
    await waitFor(() => expect(description().value).toBe('Nový popis'));
    await user.click(backToList());
    expect(leaveDialog()).toBeNull();
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups'));
  });
});

describe('the group form: what counts as unsaved', () => {
  const description = () => screen.getByLabelText<HTMLInputElement>(t('detail.edit.description'));
  const openForm = async (queryClient = testQueryClient()) => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1', queryClient));
    await screen.findByRole('list', { name: t('detail.members.list') });
    return user;
  };
  const wouldAsk = () => !window.dispatchEvent(new Event(LEAVE_GUARD_CHECK_EVENT, { cancelable: true }));
  const save = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: t('detail.edit.submit') }));

  it('a changed name', async () => {
    const user = await openForm();
    await user.type(screen.getByLabelText(new RegExp(t('detail.edit.name'))), ' B');
    expect(wouldAsk()).toBe(true);
  });

  it('#715: stored while the leave question is open, the author gets there', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const usual = putAnswer;
    putAnswer = () => gate.then(() => usual()) as unknown as Response;
    const user = await openForm();
    await user.type(screen.getByLabelText(new RegExp(t('detail.edit.name'))), ' B');
    await save(user);
    await user.click(screen.getByRole('link', { name: t('detail.backToList') }));
    await screen.findByRole('alertdialog', { name: i18n.t('common:save.leave.title') });
    await act(async () => release());
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('a reload asks while the save is on its way', async () => {
    const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const usual = putAnswer;
    putAnswer = () => gate.then(() => usual()) as unknown as Response;
    const user = await openForm();
    await user.type(screen.getByLabelText(new RegExp(t('detail.edit.name'))), ' B');
    await save(user);
    await waitFor(() => expect(calls('PUT', '/api/groups/g1')).toHaveLength(1));
    expect(reloadAsks()).toBe(true);
    await act(async () => release());
    await waitFor(() => expect(reloadAsks()).toBe(false));
  });

  it('nothing once the group is synchronised from Moodle and has no form', async () => {
    const client = testQueryClient();
    const user = await openForm(client);
    await user.type(description(), 'Nový popis');
    serverSource = 'moodle';
    serverVersion++;
    await act(() => client.invalidateQueries());
    await screen.findByText(t('detail.synced'));
    expect(wouldAsk()).toBe(false);
  });

  it('asks while a save runs; what was typed meanwhile is unsaved afterwards', async () => {
    let answer!: (response: Response) => void;
    putAnswer = () => new Promise<Response>((resolve) => (answer = resolve)) as unknown as Response;
    const user = await openForm();
    await user.type(description(), 'Popis');
    await save(user);
    expect(wouldAsk()).toBe(true);
    await user.type(description(), ' dál');
    serverDescription = 'Popis';
    serverVersion++;
    await act(async () => answer(json(group())));
    await waitFor(() => expect(wouldAsk()).toBe(true));
    expect(description().value).toBe('Popis dál');
  });

  it('asks while a save runs before what was typed since it was sent is left', async () => {
    let answer!: (response: Response) => void;
    putAnswer = () => new Promise<Response>((resolve) => (answer = resolve)) as unknown as Response;
    const user = await openForm();
    await user.type(description(), 'Popis ');
    await save(user);
    expect(wouldAsk()).toBe(true);
    await user.type(screen.getByLabelText(new RegExp(t('detail.edit.name'))), ' B');
    expect(wouldAsk()).toBe(true);
    await act(async () => answer(problem(503, 'SERVICE_UNAVAILABLE')));
  });

  it('asks again after a failed save', async () => {
    putAnswer = () => problem(503, 'SERVICE_UNAVAILABLE');
    const user = await openForm();
    await user.type(description(), 'Popis');
    await save(user);
    await screen.findByRole('alert');
    expect(wouldAsk()).toBe(true);
  });

  it('does not ask between a deleted group and the listing', async () => {
    const client = testQueryClient();
    const user = await openForm(client);
    await user.type(description(), 'Popis');
    vi.spyOn(client, 'invalidateQueries').mockReturnValue(new Promise<void>(() => undefined));
    await user.click(screen.getByRole('button', { name: t('detail.delete.button') }));
    await user.click(await screen.findByRole('button', { name: t('detail.delete.confirm') }));
    await waitFor(() => expect(client.invalidateQueries).toHaveBeenCalled());
    expect(wouldAsk()).toBe(false);
  });
});

describe('a group and a lost answer (#635, #646)', () => {
  const field = () => screen.getByLabelText<HTMLInputElement>(new RegExp(t('detail.edit.name')));
  const submit = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: t('detail.edit.submit') }));
  const puts = () => calls('PUT').map(([, i]) => JSON.parse(String(i?.body)) as Record<string, unknown>);

  it('a stored save without an answer is done: the next one goes over its version', async () => {
    putAnswer = () => {
      serverName = puts().at(-1)!['name'] as string;
      serverVersion++;
      if (puts().length === 1) throw new TypeError('Failed to fetch');
      return json(group());
    };
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await screen.findByLabelText(new RegExp(t('detail.edit.name')));
    await user.type(field(), ' A');
    await submit(user);
    await waitFor(() => expect(calls('GET', '/api/groups/g1').length).toBeGreaterThan(2));
    expect(screen.queryByRole('alert')).toBeNull();
    await user.type(field(), 'B');
    await submit(user);
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(puts()[1]).toMatchObject({ name: 'Anatomie 1. ročník AB', version: 4 });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('leaving asks while the current version is being read after a conflict', async () => {
    putAnswer = () => {
      groupGate = new Promise(() => undefined);
      return problem(409, 'VERSION_CONFLICT');
    };
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await screen.findByLabelText(new RegExp(t('detail.edit.name')));
    await user.type(field(), ' A');
    await submit(user);
    await screen.findByRole('alertdialog', { name: t('detail.edit.conflict.title') });
    expect(window.dispatchEvent(new Event(LEAVE_GUARD_CHECK_EVENT, { cancelable: true }))).toBe(false);
  });

  it('a create without an answer, then a changed name: one group, renamed', async () => {
    lostCreates = 1;
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups'));
    await user.click(await screen.findByRole('button', { name: t('list.create.open') }));
    const name = screen.getByLabelText(new RegExp(t('list.create.name')));
    await user.type(name, 'Kroužek');
    await user.click(screen.getByRole('button', { name: t('list.create.submit') }));
    await screen.findByRole('alert');
    serverName = 'Kroužek';
    serverVersion = 1;
    await user.type(name, ' B');
    await user.click(screen.getByRole('button', { name: t('list.create.submit') }));
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups/g1'));
    const posts = calls('POST', '/api/groups');
    expect(posts).toHaveLength(2);
    expect(posts[1]![1]?.body).toBe(posts[0]![1]?.body);
    expect(puts()).toEqual([{ name: 'Kroužek B', description: null, version: 1 }]);
  });
});

describe('a group created without an answer and changed since (#646)', () => {
  const name = () => screen.getByLabelText<HTMLInputElement>(new RegExp(t('list.create.name')));
  const submit = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: t('list.create.submit') }));
  const puts = () => calls('PUT').map(([, i]) => JSON.parse(String(i?.body)) as Record<string, unknown>);
  const posts = () => calls('POST', '/api/groups').map(([, i]) => i!);
  /** updateGroup as the server does it, with `lose` answers lost after storing. */
  const server = (lose = 0) => {
    serverName = 'Kroužek';
    serverVersion = 1;
    putAnswer = () => {
      const body = puts().at(-1)!;
      if (body['version'] !== serverVersion) return problem(409, 'VERSION_CONFLICT');
      serverName = body['name'] as string;
      serverVersion++;
      if (lose-- > 0) throw new TypeError('Failed to fetch');
      return json(group());
    };
  };
  const lostCreate = async () => {
    lostCreates = 1;
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups'));
    await user.click(await screen.findByRole('button', { name: t('list.create.open') }));
    await user.type(name(), 'Kroužek');
    await submit(user);
    await screen.findByRole('alert');
    vi.mocked(showToast).mockClear();
    return user;
  };
  /** The author is on the group, and a message that stays says the form's last edits are not in it. */
  const saysSo = async (typed: string) => {
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups/g1'));
    expect(vi.mocked(showToast).mock.calls).toStrictEqual([
      [
        {
          tone: 'warning',
          title: t('list.createChanged.title'),
          description: t('list.createChanged.text', { name: typed }),
        },
      ],
    ]);
  };

  it('a repeat answered REQUEST_ALREADY_DONE: the made group is read and the change is its edit (#737)', async () => {
    server();
    const user = await lostCreate();
    const usual = vi.mocked(fetch).getMockImplementation()!;
    onTestFinished(() => void vi.mocked(fetch).mockImplementation(usual));
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const response = await usual(input, init);
      if (new URL(String(input), 'https://app').pathname !== '/api/groups' || init?.method !== 'POST') return response;
      return json({ type: 'x', title: 'x', status: 409, code: 'REQUEST_ALREADY_DONE', params: { id: 'g1' } }, 409);
    });
    await user.type(name(), ' B');
    await submit(user);
    await founded('Kroužek B');
    expect(posts()).toHaveLength(2);
    expect(puts()).toEqual([expect.objectContaining({ name: 'Kroužek B', version: 1 })]);
  });

  it('renamed elsewhere: opens the group, says the edits were not saved, never overwrites', async () => {
    server();
    const user = await lostCreate();
    serverName = 'Jinde';
    serverVersion = 2;
    await user.type(name(), ' B');
    await submit(user);
    await saysSo('Kroužek B');
    expect(puts()).toEqual([expect.objectContaining({ version: 1 })]);
    expect(serverName).toBe('Jinde');
  });

  /** The author got to the group with the usual success message, and it holds `stored`. */
  const founded = async (stored: string) => {
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups/g1'));
    expect(vi.mocked(showToast).mock.calls).toStrictEqual([[{ tone: 'success', title: t('list.create.done') }]]);
    expect(serverName).toBe(stored);
  };

  it('the create and the edit after it both without an answer: the stored edit is done', async () => {
    server(1);
    const user = await lostCreate();
    await user.type(name(), ' B');
    await submit(user);
    await founded('Kroužek B');
    expect(puts()).toHaveLength(1);
  });

  it('a 500 on the edit after a create without an answer says the fault is ours (#723)', async () => {
    server();
    const user = await lostCreate();
    putAnswer = () => problem(500, 'INTERNAL_ERROR');
    await user.type(name(), ' B');
    await submit(user);
    await screen.findByText(i18n.t('common:saveServerFault'));
  });

  it('the edit cannot be read back either: the next submit goes over the version it made', async () => {
    server(1);
    const stored = putAnswer;
    putAnswer = () => {
      // Only the first write leaves the group unreadable.
      if (puts().length === 1) groupStatus = 503;
      return stored();
    };
    const user = await lostCreate();
    await user.type(name(), ' B');
    await submit(user);
    await waitFor(() => expect(puts()).toHaveLength(1));
    await screen.findByText(t('detail.edit.saveUnknown.text'));
    groupStatus = 200;
    await user.type(name(), ' C');
    await submit(user);
    await founded('Kroužek B C');
    expect(puts()[1]).toMatchObject({ version: 2 });
    expect(new Set(posts().map((i) => new Headers(i.headers).get('Idempotency-Key'))).size).toBe(1);
  });

  it('the edit unreadable, the next one lost and not stored: the one after goes over the right version', async () => {
    server();
    const stored = putAnswer;
    putAnswer = () => {
      const n = puts().length;
      if (n === 2) throw new TypeError('Failed to fetch');
      if (n !== 1) return stored();
      stored();
      groupStatus = 503;
      throw new TypeError('Failed to fetch');
    };
    const user = await lostCreate();
    await user.type(name(), ' B');
    await submit(user);
    await screen.findByText(t('detail.edit.saveUnknown.text'));
    groupStatus = 200;
    await user.type(name(), ' C');
    await submit(user);
    await screen.findByText(t('list.editNotSaved.text'));
    await user.type(name(), ' D');
    await submit(user);
    await founded('Kroužek B C D');
    expect(puts().map((p) => p['version'])).toEqual([1, 2, 2]);
  });

  it.each([
    { what: 'not stored', stored: false, title: 'left.notSaved' },
    { what: 'unreadable', stored: true, title: 'left.saveUnknown' },
  ])('left while the edit of the found group ends $what: the message is about saving', async ({ stored, title }) => {
    server();
    const write = putAnswer;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    putAnswer = () => {
      if (stored) {
        write();
        groupStatus = 503;
      }
      throw new TypeError('Failed to fetch');
    };
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'PUT') await gate;
      return usualFetch(input, init);
    });
    const user = await lostCreate();
    await user.type(name(), ' B');
    await submit(user);
    await waitFor(() => expect(calls('PUT')).toHaveLength(1));
    await act(async () => void (await goTo('/courses/new')));
    await act(() => {
      release();
      return new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(vi.mocked(showToast).mock.calls).toStrictEqual([
      [{ tone: 'warning', title: t(title), description: 'Kroužek B' }],
    ]);
  });

  it('cancelled while the list cannot be read: the list shown stays', async () => {
    server();
    const user = await lostCreate();
    await screen.findByRole('list', { name: t('list.listLabel'), hidden: true });
    listStatus = 503;
    const reads = () => calls('GET', '/api/groups').filter(([u]) => !String(u).includes('/api/groups/')).length;
    const before = reads();
    await user.click(screen.getByRole('button', { name: t('list.create.cancel') }));
    // The name is still typed: "Zrušit" asks (NAV-006).
    await user.click(await screen.findByRole('button', { name: t('list.leave.leave') }));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.getByRole('list', { name: t('list.listLabel') })).toBeTruthy();
    expect(screen.queryByText(t('list.error'))).toBeNull();
  });

  it('cancelled and started again: an empty form and a new group, and the list is read again', async () => {
    server();
    const user = await lostCreate();
    const reads = () => calls('GET', '/api/groups').filter(([u]) => !String(u).includes('/api/groups/')).length;
    const before = reads();
    await user.click(screen.getByRole('button', { name: t('list.create.cancel') }));
    // The name is still typed: "Zrušit" asks (NAV-006).
    await user.click(await screen.findByRole('button', { name: t('list.leave.leave') }));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    await user.click(screen.getByRole('button', { name: t('list.create.open') }));
    expect(name().value).toBe('');
    expect(screen.queryByRole('alert')).toBeNull();
    await user.type(name(), 'Jiný');
    await submit(user);
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups/g1'));
    expect(puts()).toEqual([]);
    const [first, second] = posts().map((i) => new Headers(i.headers).get('Idempotency-Key'));
    expect(second).not.toBe(first);
    expect(JSON.parse(String(posts()[1]!.body))).toEqual({ name: 'Jiný' });
  });

  it('the message keeps its place while the repeat runs: the list does not move under the pointer', async () => {
    server();
    const user = await lostCreate();
    const said = screen.getByRole('alert').textContent!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'POST') await gate;
      return usualFetch(input, init);
    });
    await submit(user);
    expect(screen.getByText(said).className).toContain('unseen');
    expect(screen.getByRole('button', { name: t('list.create.cancel') })).toHaveProperty('disabled', true);
    await act(async () => release());
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups/g1'));
  });

  it('a refused edit keeps the create open: the next submit repeats it, no second group', async () => {
    server();
    const stored = putAnswer;
    putAnswer = () => {
      putAnswer = stored;
      return problem(503, 'SERVICE_UNAVAILABLE');
    };
    const user = await lostCreate();
    await user.type(name(), ' B');
    await submit(user);
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(await screen.findByText(t('list.editNotSaved.text'))).toBeTruthy();
    // The group exists: the list is read again to show it.
    await waitFor(() => expect(calls('GET').filter(([u]) => /\/api\/groups(\?|$)/.test(String(u))).length).toBe(2));
    await submit(user);
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups/g1'));
    expect(posts()).toHaveLength(3);
    expect(new Set(posts().map((i) => new Headers(i.headers).get('Idempotency-Key'))).size).toBe(1);
    expect(serverName).toBe('Kroužek B');
  });
});

describe('a read in the background never takes the group form and its typed text away', () => {
  it.each([503, 404, 403])('answered %d: the form stays and a message says it', async (status) => {
    const client = testQueryClient();
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1', client));
    const field = await screen.findByLabelText<HTMLInputElement>(new RegExp(t('detail.edit.name')));
    await user.type(field, ' A');
    groupStatus = status;
    await act(() => client.invalidateQueries());
    const notice = (await screen.findByText(t('detail.stale'))).closest<HTMLElement>('[role="alert"]')!;
    if (status === 404) expect(notice.textContent).toContain(t('detail.missing'));
    expect(field.isConnected).toBe(true);
    expect(field.value).toBe('Anatomie 1. ročník A');
  });
});

describe('the heading after a save', () => {
  it('takes the saved name at once, without waiting for the read', async () => {
    putAnswer = () => json({ ...group(), name: 'Fyziologie', version: 4 });
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    const field = await screen.findByLabelText<HTMLInputElement>(new RegExp(t('detail.edit.name')));
    groupGate = new Promise(() => undefined);
    await user.clear(field);
    await user.type(field, 'Fyziologie');
    await user.click(screen.getByRole('button', { name: t('detail.edit.submit') }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Fyziologie' })).toBeTruthy();
  });
});

describe('the browser’s Back leaving the group form', () => {
  it('asks; staying keeps the form, leaving goes back', async () => {
    const user = userEvent.setup();
    render(browserRemote(i18n, '/courses/groups'));
    await act(async () => void (await goTo('/courses/groups/g1')));
    await screen.findByRole('list', { name: t('detail.members.list') });
    const description = screen.getByLabelText<HTMLInputElement>(t('detail.edit.description'));
    await user.type(description, 'Popis');
    const before = description.value;
    const dialog = () => screen.findByRole('alertdialog');
    await browserStep(-1);
    await user.click(within(await dialog()).getByRole('button', { name: t('detail.leave.stay') }));
    expect(currentLocation()).toBe('/courses/groups/g1');
    expect(window.location.pathname).toBe('/courses/groups/g1');
    expect(description.value).toBe(before);

    await browserStep(-1);
    await user.click(within(await dialog()).getByRole('button', { name: t('detail.leave.leave') }));
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups'));
    expect(window.location.pathname).toBe('/courses/groups');
  });
});

describe('#638: a group action without an answer is not called a failure', () => {
  const lose = (method: string) =>
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === method) throw new TypeError('Failed to fetch');
      return usualFetch(input, init);
    });
  const open = async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await screen.findByRole('list', { name: t('detail.members.list') });
    return user;
  };
  const said = (title: string) => `${t(title)}. ${t('left.checkState')}`;
  const code = () => ({
    validFrom: null,
    validTo: '2027-01-31T22:59:59Z',
    active: true,
    created: '2026-12-01T10:00:00Z',
  });

  it('deleting the group', async () => {
    const user = await open();
    lose('DELETE');
    await user.click(screen.getByRole('button', { name: t('detail.delete.button') }));
    const dialog = await screen.findByRole('alertdialog', { name: /^Smazat skupinu „.+“\?$/ });
    await user.click(within(dialog).getByRole('button', { name: t('detail.delete.confirm') }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(said('left.deleteUnknown'));
  });

  it('removing a member', async () => {
    const user = await open();
    lose('DELETE');
    await user.click(screen.getByRole('button', { name: t('detail.members.removeLabel', { name: 'Bart Novák' }) }));
    const dialog = await screen.findByRole('alertdialog', { name: t('detail.members.removeTitle') });
    await user.click(within(dialog).getByRole('button', { name: t('detail.members.removeConfirm') }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(said('detail.members.removeUnknown'));
  });

  it('turning the code off', async () => {
    joinCode = code();
    const user = await open();
    lose('DELETE');
    await user.click(screen.getByRole('button', { name: t('detail.code.disable') }));
    expect(await screen.findByText(said('detail.code.disableUnknown'))).toBeTruthy();
  });

  it('a new code: the earlier one may not work, and the new one was never shown', async () => {
    joinCode = code();
    const user = await open();
    await user.click(screen.getByRole('button', { name: t('detail.code.generate') }));
    await screen.findByText(t('detail.code.issuedTitle'));
    await user.click(await screen.findByRole('button', { name: t('detail.code.done') }));
    lose('POST');
    await user.click(screen.getByRole('button', { name: t('detail.code.generate') }));
    expect(await screen.findByText(t('detail.code.generateUnknown'))).toBeTruthy();
    // The code shown before is one of those that may be replaced.
    expect(screen.queryByText(t('detail.code.issuedTitle'))).toBeNull();
  });

  it('the first code of a group: nothing about an earlier one', async () => {
    const user = await open();
    lose('POST');
    await user.click(screen.getByRole('button', { name: t('detail.code.generate') }));
    expect(await screen.findByText(t('detail.code.firstUnknown'))).toBeTruthy();
  });
});

describe('#638: a new code of a group asked for while offline', () => {
  it('is not sent for certain: nothing says the earlier code may be dead', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await user.click(await screen.findByRole('button', { name: t('detail.code.generate') }));
    await user.click(await screen.findByRole('button', { name: t('detail.code.done') }));
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    onTestFinished(() => online.mockRestore());
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'POST') throw new TypeError('Failed to fetch');
      return usualFetch(input, init);
    });
    await user.click(screen.getByRole('button', { name: t('detail.code.generate') }));
    expect(await screen.findByText(t('detail.code.offline'))).toBeTruthy();
    expect(screen.queryByText(t('detail.code.generateUnknown'))).toBeNull();
  });
});

describe('one request per press, and a refusal is said', () => {
  const refused = () => i18n.t('errors:NOT_PERMITTED');
  const open = async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await screen.findByRole('list', { name: t('detail.members.list') });
    return user;
  };
  /** Two presses, one write; refused, the next press sends again. */
  const pressedTwice = async (button: () => HTMLElement) => {
    const writes = heldWrites();
    const pressed = button();
    fireEvent.click(pressed);
    fireEvent.click(pressed);
    await waitFor(() => expect(writes.sent).toHaveLength(1));
    await writes.refuse();
    expect(await screen.findByText(refused())).toBeTruthy();
    expect(writes.sent).toHaveLength(1);
    await waitFor(() => expect(button().getAttribute('data-pending')).toBeNull());
    fireEvent.click(button());
    await waitFor(() => expect(writes.sent).toHaveLength(2));
    await writes.refuse();
  };
  const inDialog = (name: string) => () => within(screen.getByRole('alertdialog')).getByRole('button', { name });

  it('adding a member', async () => {
    const user = await open();
    await user.type(screen.getByLabelText(t('detail.add.label')), 'eri');
    const name = t('detail.add.addLabel', { name: 'Erik Dvořák' });
    await screen.findByRole('button', { name });
    await pressedTwice(() => screen.getByRole('button', { name }));
  });

  it('removing a member', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: t('detail.members.removeLabel', { name: 'Bart Novák' }) }));
    await screen.findByRole('alertdialog');
    await pressedTwice(inDialog(t('detail.members.removeConfirm')));
  });

  it('a new code', async () => {
    await open();
    await pressedTwice(() => screen.getByRole('button', { name: t('detail.code.generate') }));
  });

  it('turning the code off', async () => {
    joinCode = { validFrom: null, validTo: '2027-02-01T00:00:00Z', active: true, created: '2026-12-01T10:00:00Z' };
    await open();
    await pressedTwice(() => screen.getByRole('button', { name: t('detail.code.disable') }));
  });

  it('deleting the group', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: t('detail.delete.button') }));
    await screen.findByRole('alertdialog');
    await pressedTwice(inDialog(t('detail.delete.confirm')));
  });
});
