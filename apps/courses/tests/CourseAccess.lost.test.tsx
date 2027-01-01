// @vitest-environment jsdom
// #679: adding and removing a course's access without an answer: the page does not say it failed, the list is read again, and
// sending the same form again does not add a second access.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { showToast } from '@mish/ui/toast';
import { CourseAccess } from '../src/CourseAccess';
import { loadI18n, testQueryClient } from './render';
import { fakeAuth, tokensFor } from './auth';

vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = (status: number, code: string) => json({ type: 'about:blank', title: code, status, code }, status);
const grant = {
  id: 'gr1',
  courseId: 'K',
  target: { type: 'all-authenticated' },
  unreachedChapterIds: [],
};

/** What a write meets: a refusal, a server that does not answer, no connection, an answer lost after the write. */
type Mode = 'ok' | 'refused' | 'outage' | 'offline' | 'lost';
let mode: Mode;
type Grant = typeof grant & Record<string, unknown>;
let grants: Grant[];
/** The list cannot be read. */
let unreadable: boolean;
/** As the server's idempotency: a key answers with the grant it made then, also after that grant was removed. */
const answered = new Map<string, Grant>();
/** #737: the answer of a stored key was not stored: a repeat gets only the id of the grant. */
let answerUnstored = false;
const keys: (string | null)[] = [];
let made = 0;
/** 0: one group; else so many groups, in pages of 100. */
let manyGroups = 0;
let furtherFail = false;
const sameAsked = (g: Grant, body: Record<string, unknown>) =>
  JSON.stringify([g.target, g['validFrom'] ?? null, g['validTo'] ?? null]) ===
  JSON.stringify([body['target'], body['validFrom'] ?? null, body['validTo'] ?? null]);
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  if (mode === 'offline') throw new TypeError('Failed to fetch');
  if (method === 'GET' && url.pathname === '/api/courses/K/access-grants')
    return unreadable ? problem(503, 'SERVICE_UNAVAILABLE') : json(grants);
  if (method === 'GET' && url.pathname === '/api/groups') {
    if (!manyGroups) return json({ total: 1, page: 0, elements: [{ id: 'g1', name: 'Kroužek' }] });
    const page = Number(url.searchParams.get('page'));
    if (page > 0 && furtherFail) return problem(503, 'SERVICE_UNAVAILABLE');
    const elements = Array.from({ length: 100 }, (_, i) => ({ id: `g${page * 100 + i}`, name: `S${page * 100 + i}` }));
    return json({ total: manyGroups, page, elements });
  }
  if (method === 'GET') return problem(404, 'NOT_FOUND');
  const key = new Headers(init?.headers).get('Idempotency-Key');
  if (method === 'POST') keys.push(key);
  if (mode === 'refused') return problem(403, 'NOT_PERMITTED');
  if (mode === 'outage') return problem(503, 'SERVICE_UNAVAILABLE');
  if (method === 'DELETE') {
    const id = url.pathname.split('/').pop();
    if (!grants.some((g) => g.id === id)) return problem(404, 'NOT_FOUND');
    grants = grants.filter((g) => g.id !== id);
    if (mode === 'lost') throw new TypeError('Failed to fetch');
    return new Response(null, { status: 204 });
  }
  let held = key ? answered.get(key) : undefined;
  // CRS-042: the server keeps the same access once and answers with the stored entry, whatever the key.
  const same = grants.find((g) => sameAsked(g, JSON.parse(String(init?.body)) as Record<string, unknown>));
  if (!held && same) return json(same, 201);
  if (held && answerUnstored) {
    const done = { type: 'x', title: 'x', status: 409, code: 'REQUEST_ALREADY_DONE', params: { id: held.id } };
    return json(done, 409);
  }
  if (!held) {
    held = {
      ...grant,
      ...(JSON.parse(String(init?.body)) as object),
      id: `gr${++made}`,
      creatorId: 'alice-sub',
    } as Grant;
    grants = [...grants, held];
    if (key) answered.set(key, held);
  }
  if (mode === 'lost') throw new TypeError('Failed to fetch');
  return json(held, 201);
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/date-field'), import('@mish/access/form')]);
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
afterEach(() => {
  manyGroups = 0;
  furtherFail = false;
  cleanup();
  vi.restoreAllMocks();
});
const t = (key: string) => i18n.t(`access:${key}`);
const c = (key: string) => i18n.t(`courses:${key}`);
const problemText = (code: string) => i18n.t(`errors:${code}`);
const panel = () =>
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={testQueryClient()}>
        <MemoryRouter>
          <CourseAccess courseId="K" groupsHref="/courses/groups" onChanged={() => undefined} />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
const goOffline = () => {
  mode = 'offline';
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
};

describe('the names of groups in the access of a course (#724)', () => {
  const to = (groupId: string) => ({ ...grant, id: groupId, target: { type: 'group', groupId } });
  beforeAll(async () => {
    await i18n.changeLanguage('cs');
  });

  it('are read from every page', async () => {
    manyGroups = 300;
    grants = [to('g250')];
    panel();
    expect(await screen.findByText(i18n.t('courses:access.target.group', { name: 'S250' }))).toBeTruthy();
    expect(screen.queryByText(/Názvy jsou načtené/)).toBeNull();
  });

  it('say so when a further page fails', async () => {
    manyGroups = 200;
    furtherFail = true;
    grants = [to('g150')];
    panel();
    expect(await screen.findByText(/Názvy jsou načtené u 100 z 200 skupin\./)).toBeTruthy();
    expect(screen.getByText(c('access.target.groupUnnamed'))).toBeTruthy();
  });

  it('say so when a group is beyond the pages read', async () => {
    manyGroups = 1200;
    grants = [to('g1100')];
    panel();
    expect(await screen.findByText(/Názvy jsou načtené u 1\s000 z 1\s200 skupin\./)).toBeTruthy();
    expect(screen.getByText(c('access.target.groupUnnamed'))).toBeTruthy();
  });
});

describe.each(['cs', 'en'])('#679: the access of a course, %s', (language) => {
  beforeAll(async () => {
    await i18n.changeLanguage(language);
  });
  beforeEach(() => {
    mode = 'ok';
    unreadable = false;
    grants = [];
    answered.clear();
    answerUnstored = false;
    keys.length = 0;
    made = 0;
    vi.mocked(showToast).mockClear();
  });

  async function fill() {
    const user = userEvent.setup();
    panel();
    if (grants.length === 0) await screen.findByText(c('access.empty.text'), { exact: false });
    else await screen.findByRole('list', { name: c('access.list') });
    const open = async (kind: 'all' | 'group' = 'all') => {
      if (!screen.queryByRole('button', { name: t('add.submit') }))
        await user.click(screen.getByRole('button', { name: c('access.add') }));
      await user.click(await screen.findByRole('button', { name: new RegExp(t('add.kind')) }));
      await user.click(await screen.findByRole('option', { name: t(`add.kinds.${kind}`) }));
      if (kind === 'group') {
        await user.click(await screen.findByRole('button', { name: new RegExp(t('add.group.label')) }));
        await user.click(await screen.findByRole('option', { name: 'Kroužek' }));
      }
    };
    await open();
    const send = () => user.click(screen.getByRole('button', { name: t('add.submit') }));
    return { user, send, open };
  }
  const closed = () => waitFor(() => expect(screen.queryByRole('button', { name: t('add.submit') })).toBeNull());
  const posted = (count: number) => waitFor(() => expect(keys).toHaveLength(count));
  const ofType = (type: string) => grants.filter((g) => g.target.type === type);
  const removeAll = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: new RegExp(`^${c('access.remove.button')}`) }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: c('access.remove.confirm') }));
    await screen.findByText(c('access.empty.text'), { exact: false });
  };

  it('add, remove, add the same again: a new key, and the grant is there', async () => {
    const { user, send, open } = await fill();
    await send();
    await closed();
    await removeAll(user);
    await open();
    await send();
    await closed();
    expect(grants).toHaveLength(1);
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('adding what the list already has says so, not that it was added', async () => {
    grants = [{ ...grant }];
    const { send } = await fill();
    await send();
    await closed();
    expect(showToast).toHaveBeenCalledExactlyOnceWith({ tone: 'info', title: t('add.already') });
    expect(grants).toHaveLength(1);
    expect(within(screen.getByRole('list', { name: c('access.list') })).getAllByRole('listitem')).toHaveLength(1);
  });

  const alreadyThere = async (send: () => Promise<void>) => {
    await send();
    await closed();
    expect(showToast).toHaveBeenCalledExactlyOnceWith({ tone: 'info', title: t('add.already') });
    expect(grants).toHaveLength(1);
  };

  it('adding what appeared in the list meanwhile says that it is there', async () => {
    const { send } = await fill();
    grants = [{ ...grant }];
    await alreadyThere(send);
  });

  it('adding what a list that was never read already has says that it is there', async () => {
    grants = [{ ...grant }];
    unreadable = true;
    const user = userEvent.setup();
    panel();
    await screen.findByText(c('access.error'));
    unreadable = false;
    await user.click(screen.getByRole('button', { name: c('access.add') }));
    await user.click(await screen.findByRole('button', { name: new RegExp(t('add.kind')) }));
    await user.click(await screen.findByRole('option', { name: t('add.kinds.all') }));
    await alreadyThere(() => user.click(screen.getByRole('button', { name: t('add.submit') })));
  });

  it('adding: a lost answer of a grant that the list shows ends as added', async () => {
    const { send } = await fill();
    mode = 'lost';
    await send();
    await closed();
    const list = await screen.findByRole('list', { name: c('access.list') });
    expect(list.textContent).toContain(c('access.target.all'));
    expect(screen.queryByText(t('add.unknown'))).toBeNull();
    expect(keys).toHaveLength(1);
  });

  /** A lost answer after which the list cannot be read: nothing is known. */
  async function lostUnread() {
    const form = await fill();
    mode = 'lost';
    unreadable = true;
    await form.send();
    expect(await screen.findByText(t('add.unknown'))).toBeTruthy();
    mode = 'ok';
    return form;
  }

  it('adding: sent again after a lost answer, one grant and the same key', async () => {
    const { send } = await lostUnread();
    unreadable = false;
    await send();
    await closed();
    expect(keys).toEqual([keys[0], keys[0]]);
    expect(grants).toHaveLength(1);
    // The grant of the first try is this person's own addition, not one that was there before.
    expect(showToast).toHaveBeenCalledExactlyOnceWith({ tone: 'success', title: t('add.done') });
  });

  it('adding: a grant that was there before is not the one of this try', async () => {
    grants = [{ ...grant, id: 'old' } as Grant];
    const { send } = await fill();
    mode = 'outage';
    await send();
    expect(await screen.findByText(t('add.unknown'))).toBeTruthy();
  });

  it('adding: a grant of other days is not the one asked for', async () => {
    const { send } = await fill();
    mode = 'outage';
    grants = [{ ...grant, id: 'other', validFrom: '2027-01-01T00:00:00.000Z' } as Grant];
    await send();
    expect(await screen.findByText(t('add.unknown'))).toBeTruthy();
    expect(screen.getByRole('button', { name: t('add.submit') })).toBeTruthy();
  });

  it('adding: a grant until another day is not the one asked for', async () => {
    const { send } = await fill();
    mode = 'outage';
    grants = [{ ...grant, id: 'other', validTo: '2027-01-01T22:59:59.999Z' } as Grant];
    await send();
    expect(await screen.findByText(t('add.unknown'))).toBeTruthy();
    expect(screen.getByRole('button', { name: t('add.submit') })).toBeTruthy();
  });

  it('adding: the same grant made by somebody else meanwhile is not mine', async () => {
    const { send } = await fill();
    mode = 'outage';
    grants = [{ ...grant, id: 'theirs', creatorId: 'bob-sub' } as Grant];
    await send();
    expect(await screen.findByText(t('add.unknown'))).toBeTruthy();
    expect(screen.getByRole('button', { name: t('add.submit') })).toBeTruthy();
  });

  it('adding: the grant of the lost answer was removed meanwhile: sent again, it is made anew', async () => {
    const { send } = await lostUnread();
    unreadable = false;
    grants = [];
    await send();
    await closed();
    expect(grants).toHaveLength(1);
    expect(keys).toHaveLength(3);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('adding: a repeat answered REQUEST_ALREADY_DONE ends as added, no second grant (#737)', async () => {
    const { send } = await lostUnread();
    unreadable = false;
    answerUnstored = true;
    await send();
    await closed();
    expect(keys).toEqual([keys[0], keys[0]]);
    expect(grants).toHaveLength(1);
  });

  it('adding: REQUEST_ALREADY_DONE for a grant removed meanwhile: it is made anew (#737)', async () => {
    const { send } = await lostUnread();
    unreadable = false;
    answerUnstored = true;
    grants = [];
    await send();
    await closed();
    expect(grants).toHaveLength(1);
    expect(keys).toHaveLength(3);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('adding: a resend whose grant cannot be checked is not said as added', async () => {
    const { send } = await lostUnread();
    await send();
    await posted(2);
    expect(await screen.findByText(t('add.unknown'))).toBeTruthy();
    expect(screen.getByRole('button', { name: t('add.submit') })).toBeTruthy();
  });

  it('adding: a form changed and back while the first try is undecided makes no second grant', async () => {
    const { send, open } = await lostUnread();
    mode = 'lost';
    await open('group');
    await send();
    await posted(2);
    mode = 'ok';
    unreadable = false;
    await open('all');
    await send();
    await closed();
    expect(ofType('all-authenticated')).toHaveLength(1);
    expect(keys[2]).toBe(keys[0]);
  });

  it('adding: a refusal stays a refusal', async () => {
    const { send } = await fill();
    mode = 'refused';
    await send();
    expect((await screen.findByRole('alert')).textContent).toBe(problemText('NOT_PERMITTED'));
  });

  it('adding: an outage says that the result is not known, and the same form sends the same key', async () => {
    const { send } = await fill();
    mode = 'outage';
    await send();
    expect((await screen.findByRole('alert')).textContent).toBe(t('add.unknown'));
    mode = 'ok';
    await send();
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it('adding: offline says that nothing was sent', async () => {
    const { send } = await fill();
    goOffline();
    await send();
    expect((await screen.findByRole('alert')).textContent).toBe(t('offline'));
    expect(keys).toHaveLength(0);
  });

  async function removing(next: () => void) {
    grants = [grant];
    const user = userEvent.setup();
    panel();
    await user.click(await screen.findByRole('button', { name: new RegExp(`^${c('access.remove.button')}`) }));
    const dialog = await screen.findByRole('alertdialog');
    next();
    await user.click(within(dialog).getByRole('button', { name: c('access.remove.confirm') }));
    return dialog;
  }

  it('removing: a refusal stays a refusal', async () => {
    const dialog = await removing(() => (mode = 'refused'));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(problemText('NOT_PERMITTED'));
  });

  const removeUnknown = () => `${c('access.remove.unknown')}. ${c('left.checkState')}`;
  it('removing: an outage says that the result is not known', async () => {
    const dialog = await removing(() => (mode = 'outage'));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(removeUnknown());
  });

  it('removing: a lost answer with a list that cannot be read is not said as removed', async () => {
    const dialog = await removing(() => {
      mode = 'lost';
      unreadable = true;
    });
    expect((await within(dialog).findByRole('alert')).textContent).toBe(removeUnknown());
  });

  it('removing: a lost answer of a removal that happened ends as removed', async () => {
    await removing(() => (mode = 'lost'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(await screen.findByText(c('access.empty.text'), { exact: false })).toBeTruthy();
  });

  const goneSaid = async () => {
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(await screen.findByText(c('access.empty.text'), { exact: false })).toBeTruthy();
    expect(vi.mocked(showToast)).toHaveBeenCalledExactlyOnceWith({ tone: 'info', title: c('access.remove.gone') });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: c('access.add') })));
  };
  const pressAgain = (dialog: HTMLElement) =>
    userEvent.setup().click(within(dialog).getByRole('button', { name: c('access.remove.confirm') }));

  it('removing: pressed again after a lost answer, it ends with the access gone', async () => {
    const dialog = await removing(() => {
      mode = 'lost';
      unreadable = true;
    });
    expect((await within(dialog).findByRole('alert')).textContent).toBe(removeUnknown());
    mode = 'ok';
    unreadable = false;
    await pressAgain(dialog);
    await goneSaid();
  });

  it('removing: an access that somebody else removed is not said as removed by me', async () => {
    const dialog = await removing(() => (grants = []));
    await goneSaid();
    expect(dialog.isConnected).toBe(false);
  });

  it('removing: the list already read without the access: the keyboard is not lost', async () => {
    const dialog = await removing(() => (mode = 'outage'));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(removeUnknown());
    mode = 'ok';
    grants = [];
    await pressAgain(dialog);
    await goneSaid();
  });

  it('removing: cancelled after the list lost the access, the keyboard goes to the add button', async () => {
    const dialog = await removing(() => {
      mode = 'lost';
      unreadable = true;
    });
    await within(dialog).findByRole('alert');
    // The read after it failed too: an error stands in for the rows and the button that had opened the dialog.
    await screen.findByText(c('access.error'));
    await userEvent.setup().click(within(dialog).getByRole('button', { name: c('access.remove.cancel') }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: c('access.add') })));
  });

  it('removing: a course that is gone or closed stays a refusal', async () => {
    const dialog = await removing(() => {
      grants = [];
      unreadable = true;
    });
    expect((await within(dialog).findByRole('alert')).textContent).toBe(problemText('NOT_FOUND'));
  });

  it('removing: offline says that nothing was sent', async () => {
    const dialog = await removing(goOffline);
    expect((await within(dialog).findByRole('alert')).textContent).toBe(c('left.offline'));
  });
});
