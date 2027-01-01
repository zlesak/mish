// @vitest-environment jsdom
// "Zpřístupnění" in the chapter detail (V11-8, #120; CRS-016…019): the list the server sends, the warning for a published
// chapter nobody can read, removing with the warning dialog, adding for everyone / a group / a student, and the refusals.
import { cleanup, render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import type { Chapter } from '@mish/api-client/chapters';
import AccessPanel from '../../src/reader/AccessPanel';
import { loadI18n, remote, testQueryClient } from '../render';
import { fakeAuth, tokensFor } from '../auth';
import { heldWrites } from '../heldWrites';

const chapter: Chapter = { id: 'c1', name: 'Stehenní kost', version: 5, state: 'published', ownerId: 'alice-sub' };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  json({ type: 'about:blank', title: code, status, code, ...extra }, status);

interface Grant {
  id: string;
  chapterId: string;
  target: { type: string; userId?: string; groupId?: string };
  origin: { type: string; courseId?: string };
  active: boolean;
  groupName?: string | null;
  groupOwnerName?: string | null;
  userName?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
}
const grant = (id: string, patch: Partial<Grant> = {}): Grant => ({
  id,
  chapterId: 'c1',
  target: { type: 'all-authenticated' },
  origin: { type: 'direct' },
  active: true,
  ...patch,
});

let grants: Grant[];
let grantsStatus = 200;
let deleteAnswer: (id: string) => Response;
let postAnswer: (body: Record<string, unknown>) => Response;
const studentQueries: string[] = [];
const groupQueries: URLSearchParams[] = [];
/** > 100 groups (an admin sees all of them): the first page holds 100 of this many. */
let manyGroups: number | null = null;
/** #443: the groups of the form fail with this status (200: they answer); a set gate holds their reads. */
let groupsStatus = 200;
let groupsGate: Promise<void> | null = null;
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  const key = `${method} ${url.pathname}`;
  if (key === 'GET /api/chapters/c1/access-grants')
    return grantsStatus === 200 ? json(grants) : problem(grantsStatus, 'INTERNAL_ERROR');
  if (key === 'POST /api/chapters/c1/access-grants') return postAnswer(JSON.parse(String(init?.body)));
  const del = /^DELETE \/api\/chapters\/c1\/access-grants\/(.+)$/.exec(key);
  if (del) return deleteAnswer(del[1]!);
  if (key === 'GET /api/groups' && groupsGate) await groupsGate;
  if (key === 'GET /api/groups' && groupsStatus !== 200) return problem(groupsStatus, 'SERVICE_UNAVAILABLE');
  if (key === 'GET /api/groups' && manyGroups !== null) {
    groupQueries.push(url.searchParams);
    const name = url.searchParams.get('name');
    if (name)
      return json({
        total: 1,
        page: 0,
        elements: [{ id: 'g150', name: 'Seminář Z', source: 'manual', memberCount: 1 }],
      });
    const size = Number(url.searchParams.get('size') ?? 20);
    return json({
      total: manyGroups,
      page: 0,
      elements: Array.from({ length: Math.min(size, manyGroups) }, (_, i) => ({
        id: `g${i}`,
        name: `Skupina ${i}`,
        source: 'manual',
        memberCount: 0,
      })),
    });
  }
  if (key === 'GET /api/groups')
    return json({
      total: 2,
      page: 0,
      elements: [
        { id: 'g1', name: 'Anatomie 1. ročník', source: 'manual', memberCount: 3 },
        { id: 'g2', name: 'Kroužek', source: 'manual', memberCount: 0 },
      ],
    });
  if (key === 'GET /api/users/students') {
    studentQueries.push(url.searchParams.get('q') ?? '');
    return json([{ id: 'bart-sub', name: 'Bart Novák', login: 'bart' }]);
  }
  return problem(404, 'NOT_FOUND');
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/select-dialog'), import('@mish/ui/date-field')]);
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
beforeEach(() => {
  grants = [];
  grantsStatus = 200;
  studentQueries.length = 0;
  groupQueries.length = 0;
  manyGroups = null;
  groupsStatus = 200;
  groupsGate = null;
  deleteAnswer = (id) => {
    grants = grants.filter((g) => g.id !== id);
    return new Response(null, { status: 204 });
  };
  postAnswer = (body) => {
    const created = grant('new', { target: body['target'] as Grant['target'] });
    grants = [...grants, created];
    return json(created, 201);
  };
  fetchSpy.mockClear();
});
afterEach(() => cleanup());
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`access:${key}`, options);

function panel(c: Chapter = chapter) {
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={testQueryClient()}>
        <MemoryRouter>
          <AccessPanel chapter={c} />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}
const calls = (method: string) => fetchSpy.mock.calls.filter(([, init]) => (init?.method ?? 'GET') === method);

describe('the list', () => {
  it('names who may read: everyone, own and another’s group, a deleted one, a student by id tail', async () => {
    grants = [
      grant('a'),
      grant('b', { target: { type: 'group', groupId: 'g1' }, groupName: 'Anatomie 1. ročník' }),
      grant('c', { target: { type: 'group', groupId: 'gx' }, groupName: null }),
      grant('e', { target: { type: 'group', groupId: 'gy' }, groupName: 'Kruh 7', groupOwnerName: 'Dana Nováková' }),
      grant('d', { target: { type: 'user', userId: 'user-abcdef123456' }, active: false }),
    ];
    panel();
    const list = await screen.findByRole('list', { name: t('list') });
    const text = list.textContent ?? '';
    expect(text).toContain(t('target.all'));
    expect(text).toContain(t('target.group', { name: 'Anatomie 1. ročník' }));
    expect(text).toContain(t('target.groupGone'));
    expect(text).toContain(t('target.groupOwned', { name: 'Kruh 7', owner: 'Dana Nováková' }));
    expect(text).toContain(t('target.userUnknown', { tail: '123456' }));
    expect(within(list).getAllByText(t('status.active'))).toHaveLength(4);
    expect(within(list).getAllByText(t('status.inactive'))).toHaveLength(1);
    expect(screen.queryByText(t('warning.title'))).toBeNull();
  });

  it("#389: a student grant that carries the student's name (userName) shows the name, not the id tail", async () => {
    grants = [
      grant('d', { target: { type: 'user', userId: 'user-abcdef500cc5' }, userName: 'Erik Student' }),
      grant('e', { target: { type: 'user', userId: 'user-abcdef123456' }, userName: null }),
    ];
    panel();
    const list = await screen.findByRole('list', { name: t('list') });
    const text = list.textContent ?? '';
    expect(text).toContain(t('target.user', { name: 'Erik Student' }));
    expect(text).not.toContain(t('target.userUnknown', { tail: '500cc5' }));
    expect(text).toContain(t('target.userUnknown', { tail: '123456' }));
  });

  it('warns that a published chapter without an active grant is read by nobody', async () => {
    grants = [grant('a', { active: false })];
    panel();
    expect(await screen.findByText(t('warning.title'))).toBeTruthy();
  });

  it('says so when there is no grant at all, and has no warning for a draft', async () => {
    panel({ ...chapter, state: 'draft' });
    expect(await screen.findByText(t('empty.text'))).toBeTruthy();
    expect(screen.queryByText(t('warning.title'))).toBeNull();
  });

  it('shows an error with a retry when the list cannot be loaded', async () => {
    grantsStatus = 500;
    const user = userEvent.setup();
    panel();
    expect(await screen.findByText(t('error'))).toBeTruthy();
    grantsStatus = 200;
    grants = [grant('a')];
    await user.click(screen.getByRole('button', { name: t('retry') }));
    expect(await screen.findByText(t('target.all'))).toBeTruthy();
  });

  it('offers no removal of an inherited grant (it is removed in the course)', async () => {
    grants = [grant('a'), grant('b', { origin: { type: 'course', courseId: 'k1' } })];
    panel();
    await screen.findByRole('list', { name: t('list') });
    expect(screen.getAllByRole('button', { name: new RegExp(`^${t('remove.button')}`) })).toHaveLength(1);
    expect(screen.getByText(t('origin.course'))).toBeTruthy();
  });
});

describe('CH-070: links of the text the readers may not open', () => {
  it('says them beside the access, by their texts and without naming who reads the target', async () => {
    const usual = fetchSpy.getMockImplementation()!;
    onTestFinished(() => void fetchSpy.mockImplementation(usual));
    const asked: URLSearchParams[] = [];
    fetchSpy.mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'https://app');
      const summary = /^\/api\/chapters\/(draft|closed)\/summary$/.exec(url.pathname)?.[1];
      if (summary) return json({ id: summary, state: summary === 'draft' ? 'draft' : 'published' });
      if (url.pathname === '/api/chapters/link-reach') {
        asked.push(url.searchParams);
        return json({ restrictedChapterIds: ['closed'] });
      }
      return usual(input, init);
    });
    grants = [grant('a', { target: { type: 'group', groupId: 'g1' }, groupName: 'Anatomie' })];
    const text = '<a href="/chapters/draft">rozepsaná</a> <a href="/chapters/closed">uzavřená</a>';
    panel({ ...chapter, content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text } }] } });
    expect(await screen.findByText(t('links.restricted', { links: '„uzavřená“' }))).toBeTruthy();
    expect(await screen.findByText(t('links.draft', { links: '„rozepsaná“' }))).toBeTruthy();
    expect(asked.at(-1)!.getAll('groupId')).toEqual(['g1']);
    expect(asked.at(-1)!.getAll('chapterId')).toEqual(['closed', 'draft']);
  });
});

describe('CH-070: links past the cap, and a link of the chapter to itself', () => {
  it('only says under a neutral title that not every link is checked; the own chapter is no draft link', async () => {
    const usual = fetchSpy.getMockImplementation()!;
    onTestFinished(() => void fetchSpy.mockImplementation(usual));
    fetchSpy.mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'https://app');
      const summary = /^\/api\/chapters\/([^/]+)\/summary$/.exec(url.pathname)?.[1];
      if (summary) return json({ id: summary, state: summary === 'c1' ? 'draft' : 'published' });
      return usual(input, init);
    });
    const text = ['c1', ...Array.from({ length: 25 }, (_, i) => `t${i}`)]
      .map((id) => `<a href="/chapters/${id}">${id}</a>`)
      .join(' ');
    panel({ ...chapter, content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text } }] } });
    expect(await screen.findByText(t('links.uncheckedTitle'))).toBeTruthy();
    await waitFor(() =>
      expect(fetchSpy.mock.calls.filter(([input]) => String(input).includes('/summary'))).not.toHaveLength(0),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(t('links.title'))).toBeNull();
    expect(screen.queryByText(t('links.draft', { links: '„c1“' }))).toBeNull();
  });
});

describe('removing', () => {
  it('asks with the warning first, and sends the DELETE only after the confirmation', async () => {
    grants = [grant('a'), grant('b', { target: { type: 'group', groupId: 'g1' }, groupName: 'Kroužek' })];
    const user = userEvent.setup();
    panel();
    await user.click(await screen.findByRole('button', { name: t('remove.label', { target: t('target.all') }) }));
    const dialog = await screen.findByRole('alertdialog', { name: t('remove.title') });
    expect(within(dialog).getByText(t('remove.text'))).toBeTruthy();
    expect(calls('DELETE')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: t('remove.confirm') }));
    await waitFor(() => expect(calls('DELETE')).toHaveLength(1));
    expect(String(calls('DELETE')[0]![0])).toBe('/api/chapters/c1/access-grants/a');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(screen.queryByText(t('target.all'))).toBeNull());
    // The row and its button are gone: the keyboard goes to the panel's heading.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: t('title') })));
  });

  it('cancelling sends nothing', async () => {
    grants = [grant('a')];
    const user = userEvent.setup();
    panel();
    await user.click(await screen.findByRole('button', { name: new RegExp(`^${t('remove.button')}`) }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: t('remove.cancel') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(calls('DELETE')).toHaveLength(0);
  });

  it('a 409 GRANT_INHERITED from the server (stale list) is explained in the dialog and nothing is lost', async () => {
    grants = [grant('a')];
    deleteAnswer = () => problem(409, 'GRANT_INHERITED', { params: { courseId: 'k1' } });
    const user = userEvent.setup();
    panel();
    await user.click(await screen.findByRole('button', { name: new RegExp(`^${t('remove.button')}`) }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: t('remove.confirm') }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(t('remove.inherited'));
    expect(screen.getAllByText(t('target.all')).length).toBeGreaterThan(0);
  });

  it('a 404 (already removed elsewhere) closes the dialog, reloads the list and leaves the keyboard on the heading', async () => {
    grants = [grant('a')];
    deleteAnswer = (id) => {
      grants = grants.filter((g) => g.id !== id);
      return problem(404, 'NOT_FOUND');
    };
    const user = userEvent.setup();
    panel();
    await user.click(await screen.findByRole('button', { name: new RegExp(`^${t('remove.button')}`) }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: t('remove.confirm') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(screen.queryByText(t('target.all'))).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: t('title') })));
  });
});

describe('removing another teacher’s group', () => {
  it('says before it whose the group is and that it cannot be granted again; not for one’s own', async () => {
    const user = userEvent.setup();
    grants = [
      grant('c', { target: { type: 'group', groupId: 'gx' }, groupName: 'Kruh 7', groupOwnerName: 'Dana Nováková' }),
      grant('b', { target: { type: 'group', groupId: 'g1' }, groupName: 'Kruh' }),
    ];
    panel();
    const press = async (target: string) => {
      await user.click(await screen.findByRole('button', { name: t('remove.label', { target }) }));
      return screen.findByRole('alertdialog', { name: t('remove.title') });
    };
    const foreign = await press(t('target.groupOwned', { name: 'Kruh 7', owner: 'Dana Nováková' }));
    expect(within(foreign).getByText(t('remove.foreignGroup', { owner: 'Dana Nováková' }))).toBeTruthy();
    await user.click(within(foreign).getByRole('button', { name: t('remove.cancel') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    const own = await press(t('target.group', { name: 'Kruh' }));
    expect(within(own).queryByText(/Dana Nováková/)).toBeNull();
  });
});

describe('adding', () => {
  async function openForm(user: ReturnType<typeof userEvent.setup>) {
    panel();
    await screen.findByText(t('empty.text'));
    await user.click(screen.getByRole('button', { name: t('add.title') }));
    return screen.findByRole('group', { hidden: true }).catch(() => null);
  }
  const choose = async (user: ReturnType<typeof userEvent.setup>, label: string, option: string) => {
    await user.click(await screen.findByRole('button', { name: new RegExp(label) }));
    await user.click(await screen.findByRole('option', { name: option }));
  };

  it('to all signed-in users, without dates: a POST with that target and no interval', async () => {
    const user = userEvent.setup();
    await openForm(user);
    await choose(user, t('add.kind'), t('add.kinds.all'));
    await user.click(screen.getByRole('button', { name: t('add.submit') }));
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    expect(JSON.parse(String(calls('POST')[0]![1]?.body))).toEqual({ target: { type: 'all-authenticated' } });
    expect(await screen.findByText(t('target.all'))).toBeTruthy();
    // The form closed under the keyboard: it is back on the button that opened it.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: t('add.title') })));
  });

  it('to one of the teacher\'s groups, with a day "do": the group id and the end of that day', async () => {
    const user = userEvent.setup();
    await openForm(user);
    await choose(user, t('add.kind'), t('add.kinds.group'));
    await choose(user, t('add.group.label'), 'Kroužek');
    await user.type(await screen.findByLabelText(t('add.to')), '2030-06-15');
    await user.click(screen.getByRole('button', { name: t('add.submit') }));
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    const body = JSON.parse(String(calls('POST')[0]![1]?.body)) as {
      target: unknown;
      validTo: string;
      validFrom?: string;
    };
    expect(body.target).toEqual({ type: 'group', groupId: 'g2' });
    expect(new Date(body.validTo).getTime()).toBeGreaterThan(new Date('2030-06-15T12:00:00Z').getTime() - 36e5 * 12);
    expect(body.validFrom).toBeUndefined();
  });

  it('refuses "do" before "od" without asking the server', async () => {
    const user = userEvent.setup();
    await openForm(user);
    await choose(user, t('add.kind'), t('add.kinds.all'));
    await user.type(screen.getByLabelText(t('add.from')), '2030-06-15');
    await user.type(screen.getByLabelText(t('add.to')), '2030-06-01');
    await user.click(screen.getByRole('button', { name: t('add.submit') }));
    expect(await screen.findByText(t('add.order'))).toBeTruthy();
    expect(calls('POST')).toHaveLength(0);
  });

  it('asks for a group before sending', async () => {
    const user = userEvent.setup();
    await openForm(user);
    await choose(user, t('add.kind'), t('add.kinds.group'));
    await screen.findByText(t('add.group.placeholder'));
    await user.click(screen.getByRole('button', { name: t('add.submit') }));
    expect(await screen.findByText(t('add.group.required'))).toBeTruthy();
    expect(calls('POST')).toHaveLength(0);
  });

  it('a group the server does not accept (422 GROUP_NOT_FOUND) is said so and the choice is cleared', async () => {
    postAnswer = () =>
      json(
        {
          type: 'about:blank',
          title: 'x',
          status: 422,
          code: 'VALIDATION_FAILED',
          errors: [{ pointer: '/target/groupId', code: 'GROUP_NOT_FOUND' }],
        },
        422,
      );
    const user = userEvent.setup();
    await openForm(user);
    await choose(user, t('add.kind'), t('add.kinds.group'));
    await choose(user, t('add.group.label'), 'Kroužek');
    await user.click(screen.getByRole('button', { name: t('add.submit') }));
    expect(await screen.findByText(t('add.groupGone'))).toBeTruthy();
  });

  it('#234: with more than 100 groups the select gives way to a searchable picker that asks the server by name', async () => {
    manyGroups = 150;
    const user = userEvent.setup();
    await openForm(user);
    await choose(user, t('add.kind'), t('add.kinds.group'));
    const open = await screen.findByRole('button', { name: t('add.group.button') });
    expect(screen.queryByRole('button', { name: new RegExp(`^${t('add.group.label')}`) })).toBeNull();
    await user.click(open);
    const picker = await screen.findByRole('dialog', { name: t('groupPicker.title') });
    await user.type(within(picker).getByRole('searchbox'), 'Sem');
    await user.click(await within(picker).findByRole('button', { name: /Seminář Z/ }));
    expect(groupQueries.some((q) => q.get('name') === 'Sem')).toBe(true);
    await user.click(within(picker).getByRole('button', { name: t('picker.pick') }));
    expect(await screen.findByText(t('add.group.chosen', { name: 'Seminář Z' }))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('add.submit') }));
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    expect(JSON.parse(String(calls('POST')[0]![1]?.body))).toEqual({ target: { type: 'group', groupId: 'g150' } });
  });

  it('#234: up to 100 groups the plain select stays (everything is loaded)', async () => {
    manyGroups = 100;
    const user = userEvent.setup();
    await openForm(user);
    await choose(user, t('add.kind'), t('add.kinds.group'));
    expect(await screen.findByRole('button', { name: new RegExp(t('add.group.label')) })).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('add.group.button') })).toBeNull();
  });

  it('#457: no group yet: "Založit skupinu" leads to the groups page of the remote courses', async () => {
    manyGroups = 0;
    const user = userEvent.setup();
    await openForm(user);
    await choose(user, t('add.kind'), t('add.kinds.group'));
    const create = await screen.findByRole('link', { name: t('add.group.create') });
    expect(create.getAttribute('href')).toBe('/courses/groups');
  });

  it('a student is searched from 3 characters on and sent by id', async () => {
    const user = userEvent.setup();
    await openForm(user);
    await choose(user, t('add.kind'), t('add.kinds.user'));
    await user.click(screen.getByRole('button', { name: t('add.student.button') }));
    const picker = await screen.findByRole('dialog', { name: t('picker.title') });
    const search = within(picker).getByRole('searchbox');
    await user.type(search, 'ba');
    expect(within(picker).getByText(t('picker.short.title'))).toBeTruthy();
    await user.type(search, 'r');
    await user.click(await within(picker).findByRole('button', { name: /Bart Novák/ }));
    expect(studentQueries.every((q) => q.length >= 3)).toBe(true);
    expect(studentQueries).toContain('bar');
    await user.click(within(picker).getByRole('button', { name: t('picker.pick') }));
    expect(await screen.findByText(t('add.student.chosen', { name: 'Bart Novák' }))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('add.submit') }));
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    expect(JSON.parse(String(calls('POST')[0]![1]?.body))).toEqual({ target: { type: 'user', userId: 'bart-sub' } });
    expect(await screen.findByText(t('target.user', { name: 'Bart Novák' }))).toBeTruthy();
  });
});

describe('the detail of a chapter', () => {
  it('shows the panel to the owner teacher', async () => {
    const detail = { ...chapter, content: { blocks: [] }, modelIds: [] };
    const original = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'https://app');
      if (url.pathname === '/api/chapters/c1' && (init?.method ?? 'GET') === 'GET') return json(detail);
      return original(input, init);
    });
    render(remote(i18n, '/chapters/c1'));
    expect(await screen.findByRole('heading', { name: t('title') })).toBeTruthy();
    fetchSpy.mockImplementation(original);
  });
});

describe('#441 a successful "Zkusit znovu" keeps the keyboard in the panel', () => {
  it('a retry pressed from the keyboard moves the focus to the heading of "Zpřístupnění", not to the page', async () => {
    grantsStatus = 500;
    const user = userEvent.setup();
    panel();
    expect(await screen.findByText(t('error'))).toBeTruthy();
    grantsStatus = 200;
    grants = [grant('a')];
    screen.getByRole('button', { name: t('retry') }).focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText(t('target.all'))).toBeTruthy();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: t('title') }));
  });
});

describe('#443 "Zkusit znovu" of the groups in the form keeps the keyboard in the form', () => {
  const choose = async (user: ReturnType<typeof userEvent.setup>, label: string, option: string) => {
    await user.click(await screen.findByRole('button', { name: new RegExp(label) }));
    await user.click(await screen.findByRole('option', { name: option }));
  };
  /** The form with "Skupina" chosen, its groups failed: the notice with "Zkusit znovu". */
  async function failedGroups(user: ReturnType<typeof userEvent.setup>) {
    groupsStatus = 503;
    panel();
    await screen.findByText(t('empty.text'));
    await user.click(screen.getByRole('button', { name: t('add.title') }));
    await choose(user, t('add.kind'), t('add.kinds.group'));
    const retry = await screen.findByRole('button', { name: t('retry') });
    // The select gives the focus back to its button once its list has closed: wait for that, then go to the retry.
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-haspopup')).toBe('listbox'));
    return retry;
  }
  /** Holds the next reads of the groups; the returned function answers them. */
  const holdGroups = () => {
    let release: () => void = () => undefined;
    groupsGate = new Promise<void>((resolve) => (release = resolve));
    return () => {
      groupsGate = null;
      release();
    };
  };
  const press = async (user: ReturnType<typeof userEvent.setup>, button: HTMLElement) => {
    button.focus();
    await user.keyboard('{Enter}');
  };

  it('a successful retry puts the keyboard on the select of the groups it brought, not while it is pending', async () => {
    const user = userEvent.setup();
    const retry = await failedGroups(user);
    groupsStatus = 200;
    const release = holdGroups();
    await press(user, retry);
    expect(await screen.findByText(t('add.group.loading'))).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(document.body);
    release();
    const select = await screen.findByRole('button', { name: new RegExp(t('add.group.label')) });
    await waitFor(() => expect(document.activeElement).toBe(select));
  });

  it('with more than 100 groups, the keyboard goes to the button that opens the picker', async () => {
    const user = userEvent.setup();
    const retry = await failedGroups(user);
    groupsStatus = 200;
    manyGroups = 150;
    const release = holdGroups();
    await press(user, retry);
    expect(await screen.findByText(t('add.group.loading'))).toBeTruthy();
    release();
    const open = await screen.findByRole('button', { name: t('add.group.button') });
    await waitFor(() => expect(document.activeElement).toBe(open));
  });

  it('a retry that fails again puts the keyboard on the new "Zkusit znovu"', async () => {
    const user = userEvent.setup();
    const retry = await failedGroups(user);
    const release = holdGroups();
    await press(user, retry);
    expect(await screen.findByText(t('add.group.loading'))).toBeTruthy();
    release();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: t('retry') })));
  });
});

describe('the limit of grants of one chapter', () => {
  it('a refused 501st grant names the limit and says what to do', async () => {
    postAnswer = () =>
      problem(422, 'VALIDATION_FAILED', {
        errors: [{ pointer: '', code: 'ACCESS_GRANT_LIMIT', params: { max: 500 } }],
      });
    const user = userEvent.setup();
    panel();
    await user.click(await screen.findByRole('button', { name: t('add.title') }));
    await user.click(await screen.findByRole('button', { name: new RegExp(t('add.kind')) }));
    await user.click(await screen.findByRole('option', { name: t('add.kinds.all') }));
    await user.click(screen.getByRole('button', { name: t('add.submit') }));
    expect(await screen.findByText('Kapitola má nejvýš 500 zpřístupnění. Odeberte nepotřebné.')).toBeTruthy();
  });
});

describe('one request per press, and a refusal is said', () => {
  const pressedTwice = async (button: () => HTMLElement) => {
    const writes = heldWrites();
    fireEvent.click(button());
    fireEvent.click(button());
    await waitFor(() => expect(writes.sent).toHaveLength(1));
    await writes.refuse();
    expect(await screen.findByText(i18n.t('errors:NOT_PERMITTED'))).toBeTruthy();
    expect(writes.sent).toHaveLength(1);
  };

  it('removing a grant', async () => {
    grants = [grant('a')];
    const user = userEvent.setup();
    panel();
    await user.click(await screen.findByRole('button', { name: new RegExp(`^${t('remove.button')}`) }));
    await screen.findByRole('alertdialog');
    await pressedTwice(() =>
      within(screen.getByRole('alertdialog')).getByRole('button', { name: t('remove.confirm') }),
    );
  });

  it('adding a grant', async () => {
    const user = userEvent.setup();
    panel();
    await user.click(await screen.findByRole('button', { name: t('add.title') }));
    await user.click(await screen.findByRole('button', { name: new RegExp(t('add.kind')) }));
    await user.click(await screen.findByRole('option', { name: t('add.kinds.all') }));
    await pressedTwice(() => screen.getByRole('button', { name: t('add.submit') }));
  });
});
