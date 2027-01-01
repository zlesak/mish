// @vitest-environment jsdom
// Course management (PV-4, #228; CRS-004, CRS-024, CRS-035…039, ADR 0010 R100, R101, Q15) as the teacher alice: the
// listing ("Moje kurzy" / all), founding a course (the picker offers her own and shared chapters), the editor (chapters
// in order by buttons, Alt+arrows and dragging, with a live announcement; the order saved with the course), a chapter
// her course grants do not reach marked, co-owners (the last one stays, OWNER_NOT_TEACHER),
// a version conflict, the course's grants through the chapters' access form, and the course page with an empty course.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { focusManager } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGetCourseQueryKey } from '@mish/api-client/courses';
import { COURSE_PROGRESS_KEY } from '@mish/course-context';
import { getAuthClient } from '@mish/auth';
import type { I18n } from '@mish/i18n';
import { LEAVE_GUARD_CHECK_EVENT } from '@mish/ui/leave-guard';
import { showToast } from '@mish/ui/toast';
import { fakeAuth, tokensFor } from './auth';
import { currentLocation, goTo, loadI18n, remote, testQueryClient, browserRemote, browserStep } from './render';
import { move } from '../src/order';
import { heldWrites } from './heldWrites';

// #234: the toast entry is a light stand-in that loads the queue on the first toast; the notice is judged by the call.
vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  json({ type: 'about:blank', title: code, status, code, ...extra }, status);

const chapter = (chapterId: string, name: string, over: Record<string, unknown> = {}) => ({
  chapterId,
  name,
  state: 'published',
  accessible: true,
  grantingOwnerIds: ['alice-sub'],
  ...over,
});
let serverCourse: Record<string, unknown>;
const baseCourse = () => ({
  id: 'K',
  name: 'Mozek',
  description: null,
  state: 'draft',
  version: 4,
  ownerIds: ['alice-sub'],
  creatorId: 'alice-sub',
  creatorName: 'Alice Učitelová',
  chapterIds: ['c1', 'c2', 'c3'],
  chapters: [
    chapter('c1', 'Mozeček'),
    chapter('c2', 'Mozkový kmen', { grantingOwnerIds: [] }),
    chapter('c3', 'Koncový mozek', { state: 'draft' }),
  ],
});
let listed: unknown[];
let putAnswer: (body: Record<string, unknown>) => Response;
let grants: { id: string; [key: string]: unknown }[];
let grantsFail: boolean;
let deleteGrantAnswer: (id: string) => Response;
let lostCreates = 0;
let teachersFail: boolean;
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  const key = `${method} ${url.pathname}`;
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
  switch (key) {
    case 'GET /api/courses':
      return json({ total: listed.length, page: 0, elements: listed });
    case 'POST /api/courses':
      // #524: committed, but the answer is lost.
      if (lostCreates > 0) {
        lostCreates--;
        throw new TypeError('Failed to fetch');
      }
      return json({ ...baseCourse(), id: 'NEW', version: 1, state: 'draft', ...body }, 201);
    case 'GET /api/courses/K':
      return json(serverCourse);
    case 'GET /api/courses/NEW':
      return json({ ...baseCourse(), id: 'NEW', name: 'Hlava', version: 1 });
    case 'PUT /api/courses/K':
      return putAnswer(body);
    case 'DELETE /api/courses/K':
      return new Response(null, { status: 204 });
    case 'GET /api/courses/K/access-grants':
      return grantsFail ? problem(503, 'SERVICE_UNAVAILABLE') : json(grants);
    case 'POST /api/courses/K/access-grants':
      return json({ id: 'g9', courseId: 'K', ...body }, 201);
  }
  if (method === 'DELETE' && url.pathname.startsWith('/api/courses/K/access-grants/'))
    return deleteGrantAnswer(url.pathname.split('/').pop()!);
  switch (key) {
    case 'GET /api/chapters': {
      const name = url.searchParams.get('name') ?? '';
      const elements = [
        { id: 'c1', name: 'Mozeček', state: 'published', ownerId: 'alice-sub', myRight: 'owner' },
        {
          id: 'c9',
          name: 'Hypotalamus',
          state: 'published',
          ownerId: 'dana-sub',
          creatorId: 'dana-sub',
          creatorName: 'Dana Učitelová',
          myRight: 'share',
        },
      ].filter((c) => c.name.includes(name));
      return json({ total: name ? elements.length : chaptersTotal, page: 0, elements });
    }
    case 'GET /api/users/teachers':
      if (teachersFail) return problem(503, 'SERVICE_UNAVAILABLE');
      // users.yaml `q` maxLength 100 (apps/api queryText(100)): a longer one is refused.
      if ((url.searchParams.get('q') ?? '').length > 100) return problem(400, 'REQUEST_INVALID');
      return json([{ id: 'dana-sub', name: 'Dana Učitelová', login: 'dana' }]);
    case 'GET /api/groups':
      return json({ total: 0, page: 0, elements: [] });
    case 'GET /api/chapters/reading-progress':
      return json({ total: 0, page: 0, elements: [] });
    default:
      return problem(404, 'NOT_FOUND');
  }
});
/** How many chapters `listChapters` says match; it answers two of them. */
let chaptersTotal = 2;
const calls = (method: string, path: string) =>
  fetchSpy.mock.calls.filter(
    ([u, init]) => (init?.method ?? 'GET') === method && new URL(String(u), 'https://app').pathname === path,
  );
const sent = (method: string, path: string, index = 0) =>
  JSON.parse(String(calls(method, path)[index]![1]?.body)) as Record<string, unknown>;

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`courses:${key}`, values);

beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'Alice Učitelová')).restore();
  i18n = await loadI18n();
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/select-dialog'), import('@mish/ui/select')]);
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
beforeEach(() => {
  serverCourse = baseCourse();
  listed = [{ ...baseCourse(), chapters: undefined }];
  grants = [];
  grantsFail = false;
  deleteGrantAnswer = (id) => {
    grants = grants.filter((g) => g.id !== id);
    return new Response(null, { status: 204 });
  };
  teachersFail = false;
  chaptersTotal = 2;
  lostCreates = 0;
  putAnswer = (body) => {
    serverCourse = { ...serverCourse, ...body, version: Number(serverCourse['version']) + 1 };
    return json(serverCourse);
  };
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
  // #449: the listing remembers a teacher's Všechny kurzy; a later test that lands on /courses starts from Moje kurzy.
  localStorage.clear();
});

const live = () => document.getElementById('course-order-live')!;
const orderList = () => screen.findByRole('list', { name: t('editor.chapters.list') });
const names = async () =>
  within(await orderList())
    .getAllByRole('listitem')
    .map((row) => row.querySelector('p')?.textContent);

describe('the listing (CRS-030 for a teacher)', () => {
  it('shows the teacher their own courses (mine=true) and switches to all courses (Q10 A)', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses'));
    const list = await screen.findByRole('list', { name: t('list.title') });
    expect(within(list).getByRole('link', { name: 'Mozek' }).getAttribute('href')).toBe('/courses/K');
    expect(list.textContent).toContain(t('list.chapters', { count: 3 }));
    expect(within(list).getByRole('link', { name: t('list.editLabel', { name: 'Mozek' }) })).toBeTruthy();
    expect(calls('GET', '/api/courses')[0]![0]).toContain('mine=true');
    expect(screen.getByRole('link', { name: t('list.create') }).getAttribute('href')).toBe('/courses/new');
    // #449: Zobrazit in the shared filter bar (CourseList.test.tsx has the rest of the bar).
    await user.click(screen.getByRole('button', { name: new RegExp(`^${t('list.filters.scope.all')}$`) }));
    await waitFor(() => expect(currentLocation()).toBe('/courses?scope=all'));
    await waitFor(() => expect(String(calls('GET', '/api/courses').at(-1)![0])).not.toContain('mine='));
  });

  it('an empty listing offers founding a course', async () => {
    listed = [];
    render(remote(i18n, '/courses'));
    expect(await screen.findByText(t('list.empty.teacherTitle'))).toBeTruthy();
  });
});

describe('founding a course', () => {
  it('#719: the picker says which part of the chapters it shows', async () => {
    const user = userEvent.setup();
    chaptersTotal = 304;
    render(remote(i18n, '/courses/new'));
    await user.click(await screen.findByRole('button', { name: t('editor.chapters.add') }));
    const dialog = await screen.findByRole('dialog', { name: t('picker.title') });
    const note = await within(dialog).findByText(i18n.t('common:partial.chapters', { shown: 2, total: 304 }));
    expect(note.closest('[role="status"]')).toBeTruthy();
  });

  it('#719: every chapter of the part in the course already: said once, never "0 of"', async () => {
    const user = userEvent.setup();
    chaptersTotal = 304;
    render(remote(i18n, '/courses/new'));
    const openPicker = async () => {
      await user.click(await screen.findByRole('button', { name: t('editor.chapters.add') }));
      return within(await screen.findByRole('dialog', { name: t('picker.title') }));
    };
    for (const name of ['Hypotalamus', 'Mozeček']) {
      const dialog = await openPicker();
      await user.click(await dialog.findByRole('button', { name: new RegExp(name) }));
      await user.click(dialog.getByRole('button', { name: t('picker.pick') }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
    const dialog = await openPicker();
    expect(await dialog.findByRole('heading', { name: t('picker.allTaken.title') })).toBeTruthy();
    expect(dialog.getByRole('status').textContent).toBe(t('picker.allTaken.title'));
    expect(dialog.queryByText(i18n.t('common:partial.chapters', { shown: 0, total: 304 }))).toBeNull();
  });

  it('#724: a search that finds only chapters already in the course says that, not that none matches', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/new'));
    const openPicker = async () => {
      await user.click(await screen.findByRole('button', { name: t('editor.chapters.add') }));
      return within(await screen.findByRole('dialog', { name: t('picker.title') }));
    };
    let dialog = await openPicker();
    await user.click(await dialog.findByRole('button', { name: /Mozeček/ }));
    await user.click(dialog.getByRole('button', { name: t('picker.pick') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    dialog = await openPicker();
    await user.type(dialog.getByRole('searchbox'), 'Mozeček');
    expect(await dialog.findByRole('heading', { name: t('picker.allTaken.title') })).toBeTruthy();
    expect(dialog.getByText(t('picker.allTaken.textWhole'))).toBeTruthy();
  });

  it('needs a name, adds her own and a shared chapter from the picker and creates a draft in that order', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/new'));
    await user.click(await screen.findByRole('button', { name: t('editor.saveDraft') }));
    expect(await screen.findByRole('link', { name: t('editor.nameRequired') })).toBeTruthy();
    expect(calls('POST', '/api/courses')).toHaveLength(0);
    await user.type(screen.getByLabelText(new RegExp(t('editor.name'))), '  Hlava  ');
    for (const name of ['Hypotalamus', 'Mozeček']) {
      await user.click(screen.getByRole('button', { name: t('editor.chapters.add') }));
      const dialog = await screen.findByRole('dialog', { name: t('picker.title') });
      const option = await within(dialog).findByRole('button', { name: new RegExp(name) });
      // R101: a shared chapter says whose it is.
      if (name === 'Hypotalamus')
        expect(option.textContent).toContain(t('picker.sharedBy', { name: 'Dana Učitelová' }));
      await user.click(option);
      await user.click(within(dialog).getByRole('button', { name: t('picker.pick') }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
    expect(await names()).toEqual(['Hypotalamus', 'Mozeček']);
    // Dana shared her chapter with alice, so alice's course grants reach it (R100): no mark on either.
    const rows = within(await orderList()).getAllByRole('listitem');
    expect(within(rows[0]!).queryByText(t('foreign.outside'))).toBeNull();
    expect(within(rows[1]!).queryByText(t('foreign.outside'))).toBeNull();
    // The picker lists only what alice may add (listChapters?shareable=true, SRC-026).
    expect(
      calls('GET', '/api/chapters').every(
        ([u]) => new URL(String(u), 'https://app').searchParams.get('shareable') === 'true',
      ),
    ).toBe(true);
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await waitFor(() => expect(calls('POST', '/api/courses')).toHaveLength(1));
    expect(sent('POST', '/api/courses')).toEqual({ name: 'Hlava', description: null, chapterIds: ['c9', 'c1'] });
    await waitFor(() => expect(currentLocation()).toBe('/courses/NEW/edit'));
  });
});

describe('#524 createCourse and its Idempotency-Key', () => {
  it('kept until the create is answered, also for a changed name; new for the next create', async () => {
    const user = userEvent.setup();
    const fill = async (name: string) => {
      render(remote(i18n, '/courses/new'));
      await user.type(await screen.findByLabelText(new RegExp(t('editor.name'))), name);
    };
    const submit = async (count: number) => {
      await user.click(await screen.findByRole('button', { name: t('editor.saveDraft') }));
      await waitFor(() => expect(calls('POST', '/api/courses')).toHaveLength(count));
    };
    const keys = () => calls('POST', '/api/courses').map(([, i]) => new Headers(i?.headers).get('Idempotency-Key'));
    lostCreates = 2;
    await fill('Hlava');
    await submit(1);
    await screen.findByRole('alert');
    await submit(2);
    expect(keys()[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys()[1]).toBe(keys()[0]);
    await user.type(screen.getByLabelText(new RegExp(t('editor.name'))), ' 2');
    await submit(3);
    expect(keys()[2]).toBe(keys()[0]);
    await waitFor(() => expect(currentLocation()).toBe('/courses/NEW/edit'));
    cleanup();
    await fill('Hlava 2');
    await submit(4);
    expect(sent('POST', '/api/courses', 3)).toEqual({ ...sent('POST', '/api/courses', 0), name: 'Hlava 2' });
    expect(keys()[3]).not.toBe(keys()[2]);
  });
});

describe('#409 the chapter picker keeps its search within 200 characters', () => {
  it('a pasted text over 200 asks for its whole words up to 200 (listChapters `name`, queryText(200)), silently', async () => {
    const user = userEvent.setup();
    const twentyWords = Array.from({ length: 20 }, () => 'abcdefghi').join(' ');
    render(remote(i18n, '/courses/new'));
    await user.click(await screen.findByRole('button', { name: t('editor.chapters.add') }));
    const dialog = await screen.findByRole('dialog', { name: t('picker.title') });
    const box = within(dialog).getByRole<HTMLInputElement>('searchbox');
    await user.click(box);
    await user.paste(`${twentyWords} xy`);
    const sentName = () =>
      new URL(String(calls('GET', '/api/chapters').at(-1)?.[0]), 'https://app').searchParams.get('name');
    await waitFor(() => expect(sentName()).toBe(twentyWords));
    for (const [u] of calls('GET', '/api/chapters'))
      expect((new URL(String(u), 'https://app').searchParams.get('name') ?? '').length).toBeLessThanOrEqual(200);
    expect(box.value).toBe(`${twentyWords} xy`);
  });
});

describe('the editor: the order of the chapters (CRS-004)', () => {
  it('buttons move a chapter, the keyboard stays on it, a live region announces the position; the order is saved', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    expect(await names()).toEqual(['Mozeček', 'Mozkový kmen', 'Koncový mozek']);
    const up = screen.getByRole('button', { name: t('editor.chapters.up', { name: 'Koncový mozek' }) });
    await user.click(up);
    expect(await names()).toEqual(['Mozeček', 'Koncový mozek', 'Mozkový kmen']);
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: t('editor.chapters.up', { name: 'Koncový mozek' }) }),
    );
    const region = live();
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.textContent).toBe(t('editor.chapters.moved', { name: 'Koncový mozek', position: 2, total: 3 }));
    // The first chapter cannot go up.
    expect(
      screen.getByRole('button', { name: t('editor.chapters.up', { name: 'Mozeček' }) }).hasAttribute('disabled'),
    ).toBe(true);
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await waitFor(() => expect(calls('PUT', '/api/courses/K')).toHaveLength(1));
    const body = sent('PUT', '/api/courses/K');
    expect(body['chapterIds']).toEqual(['c1', 'c3', 'c2']);
    expect(body['version']).toBe(4);
    // The owners did not change: not sent (course.manage-owners is a separate action).
    expect(body).not.toHaveProperty('ownerIds');
  });

  it('Alt+↑ / Alt+↓ on a row move it without a mouse (WCAG 2.1.1); at the top the keyboard moves to "Dolů"', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    // From "Nahoru", which the move to the top disables: the keyboard must go on to "Dolů" of the same row.
    screen.getByRole('button', { name: t('editor.chapters.up', { name: 'Mozkový kmen' }) }).focus();
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}');
    expect(await names()).toEqual(['Mozkový kmen', 'Mozeček', 'Koncový mozek']);
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: t('editor.chapters.down', { name: 'Mozkový kmen' }) }),
    );
    expect(live().textContent).toBe(t('editor.chapters.moved', { name: 'Mozkový kmen', position: 1, total: 3 }));
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}{Alt>}{ArrowDown}{/Alt}');
    expect(await names()).toEqual(['Mozeček', 'Koncový mozek', 'Mozkový kmen']);
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await waitFor(() => expect(calls('PUT', '/api/courses/K')).toHaveLength(1));
    expect(sent('PUT', '/api/courses/K')['chapterIds']).toEqual(['c1', 'c3', 'c2']);
  });

  it('Alt+↑ on the first row and Alt+↓ on the last change nothing and announce nothing (the move is clamped)', async () => {
    const items = ['a', 'b', 'c'];
    expect(move(items, 0, -1)).toBe(items);
    expect(move(items, 2, 3)).toBe(items);
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    screen.getByRole('button', { name: t('editor.chapters.down', { name: 'Mozeček' }) }).focus();
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}');
    expect(await names()).toEqual(['Mozeček', 'Mozkový kmen', 'Koncový mozek']);
    expect(live().textContent).toBe('');
    screen.getByRole('button', { name: t('editor.chapters.up', { name: 'Koncový mozek' }) }).focus();
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    expect(await names()).toEqual(['Mozeček', 'Mozkový kmen', 'Koncový mozek']);
    expect(live().textContent).toBe('');
  });

  it('dragging a row onto another moves it there and announces it', async () => {
    render(remote(i18n, '/courses/K/edit'));
    const rows = within(await orderList()).getAllByRole('listitem');
    const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
    fireEvent.dragStart(rows[0]!, { dataTransfer });
    fireEvent.dragOver(rows[2]!, { dataTransfer });
    fireEvent.drop(rows[2]!, { dataTransfer });
    expect(await names()).toEqual(['Mozkový kmen', 'Koncový mozek', 'Mozeček']);
    expect(live().textContent).toBe(t('editor.chapters.moved', { name: 'Mozeček', position: 3, total: 3 }));
  });

  it('removing a chapter and the reach and draft marks', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    const rows = within(await orderList()).getAllByRole('listitem');
    expect(within(rows[1]!).getByText(t('foreign.outside'))).toBeTruthy();
    expect(within(rows[2]!).getByText(t('state.draft'))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('editor.chapters.remove', { name: 'Mozkový kmen' }) }));
    expect(await names()).toEqual(['Mozeček', 'Koncový mozek']);
    expect(live().textContent).toBe(t('editor.chapters.removed', { name: 'Mozkový kmen' }));
  });

  it('after a removal the keyboard stays in the list: the next row’s "Odebrat", the one above, then "Přidat kapitolu"', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    const removeOf = (name: string) => screen.getByRole('button', { name: t('editor.chapters.remove', { name }) });
    await user.click(removeOf('Mozkový kmen'));
    await waitFor(() => expect(document.activeElement).toBe(removeOf('Koncový mozek')));
    await user.click(removeOf('Koncový mozek'));
    await waitFor(() => expect(document.activeElement).toBe(removeOf('Mozeček')));
    await user.click(removeOf('Mozeček'));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: t('editor.chapters.add') })),
    );
  });
});

describe('the editor: state, owners, conflicts (CRS-024, Q15)', () => {
  it('NAV-028: the button says draft, publishing or saving a published course', async () => {
    const user = userEvent.setup();
    serverCourse = baseCourse();
    render(remote(i18n, '/courses/K/edit'));
    await screen.findByRole('button', { name: 'Uložit koncept' });
    await user.click(screen.getByRole('button', { name: new RegExp(t('editor.state')) }));
    await user.click(await screen.findByRole('option', { name: t('state.published') }));
    await user.click(screen.getByRole('button', { name: 'Publikovat' }));
    expect(await screen.findByRole('button', { name: 'Uložit změny' })).toBeTruthy();
  });

  it('publishing is the state field saved with the course', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    await user.click(screen.getByRole('button', { name: new RegExp(t('editor.state')) }));
    await user.click(await screen.findByRole('option', { name: t('state.published') }));
    await user.click(screen.getByRole('button', { name: t('editor.publish') }));
    await waitFor(() => expect(calls('PUT', '/api/courses/K')).toHaveLength(1));
    expect(sent('PUT', '/api/courses/K')['state']).toBe('published');
  });

  it('the last owner cannot be removed; a co-owner is found from 3 characters and saved with the course', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    const owners = await screen.findByRole('list', { name: t('owners.list') });
    expect(owners.textContent).toContain(t('owners.you', { name: 'Alice Učitelová' }));
    const removeAlice = screen.getByRole('button', { name: t('owners.remove', { name: 'Alice Učitelová' }) });
    expect(removeAlice.hasAttribute('disabled')).toBe(true);
    await user.click(screen.getByRole('button', { name: t('owners.add') }));
    const dialog = await screen.findByRole('dialog', { name: t('owners.picker.title') });
    await user.type(within(dialog).getByRole('searchbox'), 'dan');
    await user.click(await within(dialog).findByRole('button', { name: /Dana Učitelová/ }));
    await user.click(within(dialog).getByRole('button', { name: t('owners.picker.pick') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await screen.findByRole('list', { name: t('owners.list') })).textContent).toContain('Dana Učitelová');
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await waitFor(() => expect(calls('PUT', '/api/courses/K')).toHaveLength(1));
    expect(sent('PUT', '/api/courses/K')['ownerIds']).toEqual(['alice-sub', 'dana-sub']);
  });

  it('#385 removing a co-owner keeps the keyboard in "Vlastníci": the next row’s "Odebrat", then "Přidat spoluvlastníka"', async () => {
    const user = userEvent.setup();
    serverCourse = { ...baseCourse(), ownerIds: ['alice-sub', 'dana-sub', 'eva-sub'] };
    render(remote(i18n, '/courses/K/edit'));
    const owners = await screen.findByRole('list', { name: t('owners.list') });
    const removes = () => within(owners).getAllByRole('button');
    expect(removes()).toHaveLength(3);
    // Dana (the middle row): the focus moves to the row that takes her place (Eva's).
    await user.click(removes()[1]!);
    await waitFor(() => expect(removes()).toHaveLength(2));
    await waitFor(() => expect(document.activeElement).toBe(removes()[1]));
    // Eva (the last row): the one above is Alice's, off as the last owner, so "Přidat spoluvlastníka" takes it.
    await user.click(removes()[1]!);
    await waitFor(() => expect(removes()).toHaveLength(1));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: t('owners.add') })));
  });

  it('#385 "Uložit kurz" from the keyboard keeps the focus on it; picked co-owners keep their names', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    await user.click(screen.getByRole('button', { name: t('owners.add') }));
    const dialog = await screen.findByRole('dialog', { name: t('owners.picker.title') });
    await user.type(within(dialog).getByRole('searchbox'), 'dan');
    await user.click(await within(dialog).findByRole('button', { name: /Dana Učitelová/ }));
    await user.click(within(dialog).getByRole('button', { name: t('owners.picker.pick') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Dana's chapter: once she is an owner her grants reach it, alice's still not (R100; the server's answer says so).
    putAnswer = (body) => {
      serverCourse = {
        ...serverCourse,
        ...body,
        chapters: baseCourse().chapters.map((c) =>
          c.chapterId === 'c2' ? { ...c, grantingOwnerIds: ['dana-sub'] } : c,
        ),
        version: Number(serverCourse['version']) + 1,
      };
      return json(serverCourse);
    };
    const reads = calls('GET', '/api/courses/K').length;
    const saveButton = screen.getByRole('button', { name: t('editor.saveDraft') });
    saveButton.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(calls('PUT', '/api/courses/K')).toHaveLength(1));
    // The course is read again after the save (the listings and this course): the form stays, so does the focus.
    await waitFor(() => expect(calls('GET', '/api/courses/K').length).toBeGreaterThan(reads));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t('editor.saveDraft') }));
    expect(screen.getByRole('button', { name: t('editor.saveDraft') })).toBe(saveButton);
    expect((await screen.findByRole('list', { name: t('owners.list') })).textContent).toContain('Dana Učitelová');
    await waitFor(() => expect(screen.queryByText(t('foreign.outside'))).toBeNull());
    expect(screen.getByText(t('foreign.coOwners'))).toBeTruthy();
    // A save without a change sends nothing (#635); the next one expects the version the server gave the first one.
    await user.keyboard('{Enter}');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls('PUT', '/api/courses/K')).toHaveLength(1);
    await user.type(screen.getByLabelText(new RegExp(t('editor.name'))), ' 2');
    saveButton.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(calls('PUT', '/api/courses/K')).toHaveLength(2));
    expect(sent('PUT', '/api/courses/K', 1)['version']).toBe(5);
    expect(sent('PUT', '/api/courses/K', 1)['ownerIds']).toBeUndefined();
  });

  it('#415 a pasted co-owner search over 100 asks once for its whole words up to 100, silently', async () => {
    const user = userEvent.setup();
    // 89 + 1 + 14 = 104 characters; a hard cut at 100 would end inside the last word.
    const nineWords = Array.from({ length: 9 }, () => 'abcdefghi').join(' ');
    render(remote(i18n, '/courses/K/edit'));
    await user.click(await screen.findByRole('button', { name: t('owners.add') }));
    const dialog = await screen.findByRole('dialog', { name: t('owners.picker.title') });
    const box = within(dialog).getByRole<HTMLInputElement>('searchbox');
    await user.click(box);
    await user.paste(`${nineWords} abcdefghijklmn`);
    const sentQ = () =>
      calls('GET', '/api/users/teachers').map(([u]) => new URL(String(u), 'https://app').searchParams.get('q') ?? '');
    expect(await within(dialog).findByRole('button', { name: /Dana Učitelová/ })).toBeTruthy();
    expect(sentQ()).toEqual([nineWords]);
    expect(box.value).toBe(`${nineWords} abcdefghijklmn`);
    expect(screen.queryByText(i18n.t('common:searchNotice.shortened', { max: 100 }))).toBeNull();
  });

  it('#419 a failed co-owner search says the teachers could not be loaded, not the chapters', async () => {
    const user = userEvent.setup();
    teachersFail = true;
    render(remote(i18n, '/courses/K/edit'));
    await user.click(await screen.findByRole('button', { name: t('owners.add') }));
    const dialog = await screen.findByRole('dialog', { name: t('owners.picker.title') });
    await user.type(within(dialog).getByRole('searchbox'), 'dan');
    expect(await within(dialog).findByText(t('owners.picker.error'))).toBeTruthy();
    expect(t('owners.picker.error')).not.toBe('owners.picker.error');
    expect(within(dialog).queryByText(t('picker.error'))).toBeNull();
  });

  it('422 OWNER_NOT_TEACHER and 400 at /ownerIds are said in words', async () => {
    const user = userEvent.setup();
    putAnswer = () =>
      problem(422, 'VALIDATION_FAILED', { errors: [{ pointer: '/ownerIds/1', code: 'OWNER_NOT_TEACHER' }] });
    render(remote(i18n, '/courses/K/edit'));
    await user.click(await screen.findByRole('button', { name: t('owners.add') }));
    const dialog = await screen.findByRole('dialog', { name: t('owners.picker.title') });
    await user.type(within(dialog).getByRole('searchbox'), 'dan');
    await user.click(await within(dialog).findByRole('button', { name: /Dana Učitelová/ }));
    await user.click(within(dialog).getByRole('button', { name: t('owners.picker.pick') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      t('errors.OWNER_NOT_TEACHER', { name: 'Dana Učitelová' }),
    );
    putAnswer = () => problem(400, 'REQUEST_INVALID', { errors: [{ pointer: '/ownerIds', code: 'MIN_ITEMS' }] });
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(t('errors.LAST_OWNER')));
  });

  it('422 CHAPTER_NOT_FOUND names the chapter', async () => {
    const user = userEvent.setup();
    putAnswer = () =>
      problem(422, 'VALIDATION_FAILED', { errors: [{ pointer: '/chapterIds/1', code: 'CHAPTER_NOT_FOUND' }] });
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    await user.type(screen.getByLabelText(new RegExp(t('editor.name'))), ' 2');
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      t('errors.CHAPTER_NOT_FOUND', { name: 'Mozkový kmen' }),
    );
  });

  it('a version conflict asks first; the loaded course fills the fields and the next save sends its version (#635)', async () => {
    const user = userEvent.setup();
    putAnswer = () => {
      serverCourse = {
        ...baseCourse(),
        name: 'Mozek (Dana)',
        description: 'Popis od Dany',
        state: 'published',
        ownerIds: ['alice-sub', 'dana-sub'],
        version: 5,
      };
      putAnswer = (body) => json({ ...serverCourse, ...body, version: 6 });
      return problem(409, 'VERSION_CONFLICT', { params: { currentVersion: 5 } });
    };
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    const field = (label: string) => screen.getByLabelText(new RegExp(t(label))) as HTMLInputElement;
    await user.type(field('editor.name'), ' moje');
    const saveButton = screen.getByRole('button', { name: t('editor.saveDraft') });
    saveButton.focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
    // Nothing typed is replaced before the author asks for it; staying keeps it.
    await user.click(within(dialog).getByRole('button', { name: t('editor.conflict.back') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(field('editor.name').value).toBe('Mozek moje');
    putAnswer = () => problem(409, 'VERSION_CONFLICT');
    saveButton.focus();
    await user.keyboard('{Enter}');
    const again = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
    expect(sent('PUT', '/api/courses/K', 1)['version']).toBe(4);
    putAnswer = (body) => json({ ...serverCourse, ...body, version: 6 });
    await user.click(within(again).getByRole('button', { name: t('editor.conflict.reload') }));
    await waitFor(() => expect(field('editor.name').value).toBe('Mozek (Dana)'));
    expect(field('editor.description').value).toBe('Popis od Dany');
    expect(screen.getByRole('button', { name: new RegExp(t('editor.state')) }).textContent).toContain(
      t('state.published'),
    );
    expect(within(screen.getByRole('list', { name: t('owners.list') })).getAllByRole('listitem')).toHaveLength(2);
    // #385: the page's heading follows the server as well (the course is read again), the form stays and so does the focus.
    expect(
      await screen.findByRole('heading', { level: 1, name: t('editor.editNamed', { name: 'Mozek (Dana)' }) }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: t('editor.save') })).toBe(saveButton);
    await user.type(field('editor.name'), ' 2');
    await user.click(saveButton);
    await waitFor(() => expect(calls('PUT', '/api/courses/K')).toHaveLength(3));
    expect(sent('PUT', '/api/courses/K', 2)['version']).toBe(5);
    expect(sent('PUT', '/api/courses/K', 2)['state']).toBe('published');
    expect(sent('PUT', '/api/courses/K', 2)['description']).toBe('Popis od Dany');
    // Dana's owners are the course's now: nothing to change, so none are sent.
    expect(sent('PUT', '/api/courses/K', 2)['ownerIds']).toBeUndefined();
  });

  it('#604: opened again during a save, the old fields never go with the new version: conflict, not overwrite', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const real = fetchSpy.getMockImplementation()!;
    let held = true;
    // The API's own rule: the save of another version is a conflict.
    putAnswer = (body) => {
      if (body['version'] !== serverCourse['version']) return problem(409, 'VERSION_CONFLICT');
      serverCourse = { ...serverCourse, ...body, version: Number(serverCourse['version']) + 1 };
      return json(serverCourse);
    };
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'PUT' && held) {
        held = false;
        await gate;
      }
      return real(input, init);
    });
    try {
      const user = userEvent.setup();
      render(remote(i18n, '/courses/K/edit'));
      await orderList();
      const field = () => screen.getByLabelText<HTMLInputElement>(new RegExp(t('editor.name')));
      await user.clear(field());
      await user.type(field(), 'Histologie');
      await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
      await waitFor(() => expect(calls('PUT', '/api/courses/K')).toHaveLength(1));
      await act(async () => void (await goTo('/courses/new')));
      await act(async () => void (await goTo('/courses/K/edit')));
      await orderList();
      expect(field().value).toBe('Mozek');
      await act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      await user.type(field(), ' 2');
      await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
      const dialog = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
      await user.click(within(dialog).getByRole('button', { name: t('editor.conflict.reload') }));
      await waitFor(() => expect(field().value).toBe('Histologie'));
      expect(sent('PUT', '/api/courses/K', 1)['version']).toBe(4);
      expect(serverCourse['name']).toBe('Histologie');
    } finally {
      fetchSpy.mockImplementation(real);
    }
  });

  it('a background refetch (window focus) after a co-owner saved never drops unsaved edits; the 409 tells on save', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    const field = () => screen.getByLabelText(new RegExp(t('editor.name'))) as HTMLInputElement;
    await user.clear(field());
    await user.type(field(), 'Moje neuložená změna');
    const reads = calls('GET', '/api/courses/K').length;
    serverCourse = { ...baseCourse(), name: 'Mozek (Dana)', version: 5 };
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(calls('GET', '/api/courses/K')).toHaveLength(reads);
    expect(field().value).toBe('Moje neuložená změna');
    focusManager.setFocused(undefined);
  });

  it('#523: opening the editor reads the course again, not the copy the course page left in the cache', async () => {
    const queryClient = testQueryClient();
    queryClient.setQueryData(getGetCourseQueryKey('K'), baseCourse() as never);
    serverCourse = { ...baseCourse(), name: 'Mozek (Dana)', version: 5 };
    render(remote(i18n, '/courses/K/edit', queryClient));
    await orderList();
    expect(screen.getByLabelText(new RegExp(t('editor.name')))).toHaveProperty('value', 'Mozek (Dana)');
  });

  it('each page has its own title (a unique document title per route): the editor is not the course page', async () => {
    render(remote(i18n, '/courses/K/edit'));
    expect(
      await screen.findByRole('heading', { level: 1, name: t('editor.editNamed', { name: 'Mozek' }) }),
    ).toBeTruthy();
    cleanup();
    render(remote(i18n, '/courses/K'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Mozek' })).toBeTruthy();
    cleanup();
    render(remote(i18n, '/courses/new'));
    expect(await screen.findByRole('heading', { level: 1, name: t('editor.createTitle') })).toBeTruthy();
    expect(t('editor.editNamed', { name: 'Mozek' })).not.toBe('Mozek');
  });

  it('deleting asks first, then goes back to the listing', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await user.click(await screen.findByRole('button', { name: t('editor.delete.button') }));
    const dialog = await screen.findByRole('alertdialog', { name: /^Smazat kurz „.+“\?$/ });
    expect(calls('DELETE', '/api/courses/K')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: t('editor.delete.confirm') }));
    await waitFor(() => expect(calls('DELETE', '/api/courses/K')).toHaveLength(1));
    await waitFor(() => expect(currentLocation()).toBe('/courses'));
  });

  it('a course of another teacher is not offered for editing (D1; the API refuses anyway)', async () => {
    serverCourse = { ...baseCourse(), ownerIds: ['dana-sub'] };
    render(remote(i18n, '/courses/K/edit'));
    // #993: the course itself opens for them, so the card of the chapter and the model, not "not available".
    expect(await screen.findByRole('heading', { level: 1, name: t('editor.notOwner.title') })).toBeTruthy();
    expect(screen.getByText(t('editor.notOwner.text'))).toBeTruthy();
    expect(screen.getByRole('link', { name: t('editor.notOwner.back') }).getAttribute('href')).toBe('/courses/K');
    expect(document.querySelector('[data-error-view="forbidden"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: t('editor.saveDraft') })).toBeNull();
  });
});

// #381: the shell's role guard (the test stand-in wraps its page in `data-require-role`; the real one shows sign-in or
// 403 before the page's code downloads). The admin's pass through the edit guard is in Courses.admin.test.tsx.
describe('route guards of the remote courses', () => {
  it('founding a course is for teachers', async () => {
    render(remote(i18n, '/courses/new'));
    await waitFor(() => expect(document.querySelector('[data-require-role="teacher"]')).not.toBeNull());
  });

  it('the editor admits a teacher through the teacher guard; the listing and the course page have none', async () => {
    render(remote(i18n, '/courses/K/edit'));
    await waitFor(() => expect(document.querySelector('[data-require-role="teacher"]')).not.toBeNull());
    cleanup();
    render(remote(i18n, '/courses/K'));
    await screen.findByRole('list', { name: t('page.chapters') });
    expect(document.querySelector('[data-require-role]')).toBeNull();
    cleanup();
    render(remote(i18n, '/courses'));
    await screen.findByRole('list', { name: t('list.title') });
    expect(document.querySelector('[data-require-role]')).toBeNull();
  });
});

describe('the course grants (CRS-005, CRS-035)', () => {
  it('"Založit skupinu" (no group yet) leads to the groups page of this remote (#381, #457)', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    expect(await screen.findByText(new RegExp(t('access.empty.title')))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('access.add') }));
    const ta = (key: string) => i18n.t(`access:${key}`);
    await user.click(await screen.findByRole('button', { name: new RegExp(ta('add.kind')) }));
    await user.click(await screen.findByRole('option', { name: ta('add.kinds.group') }));
    const create = await screen.findByRole('link', { name: ta('add.group.create') });
    expect(create.getAttribute('href')).toBe('/courses/groups');
  });

  it('adds a grant to all signed-in users through the chapters’ access form, as a course grant', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    expect(await screen.findByText(new RegExp(t('access.empty.title')))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('access.add') }));
    const ta = (key: string) => i18n.t(`access:${key}`);
    await user.click(await screen.findByRole('button', { name: new RegExp(ta('add.kind')) }));
    await user.click(await screen.findByRole('option', { name: ta('add.kinds.all') }));
    grants = [{ id: 'g9', courseId: 'K', target: { type: 'all-authenticated' } }];
    await user.click(screen.getByRole('button', { name: ta('add.submit') }));
    await waitFor(() => expect(calls('POST', '/api/courses/K/access-grants')).toHaveLength(1));
    expect(sent('POST', '/api/courses/K/access-grants')).toEqual({ target: { type: 'all-authenticated' } });
    expect(calls('POST', '/api/chapters/c1/access-grants')).toHaveLength(0);
    const list = await screen.findByRole('list', { name: t('access.list') });
    expect(list.textContent).toContain(t('access.target.all'));
  });

  it('CRS-039: a grant says how many chapters it reaches and names the ones it does not; a full reach says nothing', async () => {
    grants = [
      { id: 'g1', courseId: 'K', target: { type: 'all-authenticated' }, unreachedChapterIds: ['c2'] },
      { id: 'g2', courseId: 'K', target: { type: 'all-authenticated' }, unreachedChapterIds: [] },
    ];
    render(remote(i18n, '/courses/K/edit'));
    const list = await screen.findByRole('list', { name: t('access.list') });
    const rows = within(list).getAllByRole('listitem');
    expect(rows[0]!.textContent).toContain(t('access.reach.count', { reached: 2, total: 3 }));
    expect(rows[0]!.textContent).toContain(t('access.reach.unreached', { names: 'Mozkový kmen' }));
    expect(rows[1]!.textContent).not.toContain(t('access.reach.count', { reached: 3, total: 3 }));
  });
});

describe('#437 removing a course grant keeps the keyboard in the section', () => {
  // Three students the page has no names for: "Student …000001" etc.
  const studentGrant = (n: number) => ({
    id: `g${n}`,
    courseId: 'K',
    target: { type: 'user', userId: `user-00000${n}` },
  });
  const removeButton = (n: number) =>
    screen.findByRole('button', {
      name: t('access.remove.label', { target: t('access.target.userUnknown', { tail: `00000${n}` }) }),
    });
  const removeAndConfirm = async (user: ReturnType<typeof userEvent.setup>, n: number) => {
    await user.click(await removeButton(n));
    const dialog = await screen.findByRole('alertdialog', { name: t('access.remove.title') });
    await user.click(within(dialog).getByRole('button', { name: t('access.remove.confirm') }));
    return dialog;
  };

  it('the middle of three: focus goes to the "Odebrat" of the grant now in its place', async () => {
    grants = [studentGrant(1), studentGrant(2), studentGrant(3)];
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await removeAndConfirm(user, 2);
    await waitFor(() => expect(calls('DELETE', '/api/courses/K/access-grants/g2')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    const next = await removeButton(3);
    await waitFor(() => expect(document.activeElement).toBe(next));
  });

  it('the last of three: focus goes to the one above', async () => {
    grants = [studentGrant(1), studentGrant(2), studentGrant(3)];
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await removeAndConfirm(user, 3);
    await waitFor(() => expect(screen.queryByText(t('access.target.userUnknown', { tail: '000003' }))).toBeNull());
    const above = await removeButton(2);
    await waitFor(() => expect(document.activeElement).toBe(above));
  });

  it('the only one: focus goes to "Přidat zpřístupnění"', async () => {
    grants = [studentGrant(1)];
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await removeAndConfirm(user, 1);
    expect(await screen.findByText(new RegExp(t('access.empty.title')))).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: t('access.add') })));
  });

  it('the first of three: focus goes to the "Odebrat" of the new first grant', async () => {
    grants = [studentGrant(1), studentGrant(2), studentGrant(3)];
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await removeAndConfirm(user, 1);
    await waitFor(() => expect(screen.queryByText(t('access.target.userUnknown', { tail: '000001' }))).toBeNull());
    const first = await removeButton(2);
    await waitFor(() => expect(document.activeElement).toBe(first));
  });

  it('a later change of the list (a grant added) leaves the focus where the user is', async () => {
    grants = [studentGrant(1), studentGrant(2), studentGrant(3)];
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await removeAndConfirm(user, 2);
    const next = await removeButton(3);
    await waitFor(() => expect(document.activeElement).toBe(next));
    const add = screen.getByRole('button', { name: t('access.add') });
    await user.click(add);
    const ta = (key: string) => i18n.t(`access:${key}`);
    await user.click(await screen.findByRole('button', { name: new RegExp(ta('add.kind')) }));
    await user.click(await screen.findByRole('option', { name: ta('add.kinds.all') }));
    grants = [...grants, { id: 'g9', courseId: 'K', target: { type: 'all-authenticated' } }];
    await user.click(screen.getByRole('button', { name: ta('add.submit') }));
    expect(await screen.findByText(t('access.target.all'))).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(add);
  });

  it('the list cannot be reloaded after the removal: focus goes to "Přidat zpřístupnění" and stays there once it loads', async () => {
    grants = [studentGrant(1), studentGrant(2), studentGrant(3)];
    deleteGrantAnswer = (id) => {
      grants = grants.filter((g) => g.id !== id);
      grantsFail = true;
      return new Response(null, { status: 204 });
    };
    const queryClient = testQueryClient();
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit', queryClient));
    await removeAndConfirm(user, 2);
    expect(await screen.findByText(t('access.error'))).toBeTruthy();
    const add = screen.getByRole('button', { name: t('access.add') });
    await waitFor(() => expect(document.activeElement).toBe(add));
    grantsFail = false;
    await act(() => queryClient.invalidateQueries());
    await removeButton(3);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(add);
  });

  it('cancelling returns the focus to the "Odebrat" that opened the dialog', async () => {
    grants = [studentGrant(1), studentGrant(2), studentGrant(3)];
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    const opener = await removeButton(2);
    await user.click(opener);
    const dialog = await screen.findByRole('alertdialog', { name: t('access.remove.title') });
    await user.click(within(dialog).getByRole('button', { name: t('access.remove.cancel') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
    expect(calls('DELETE', '/api/courses/K/access-grants/g2')).toHaveLength(0);
  });

  it('a failed removal keeps the dialog with the error and the focus in it; cancelling then returns it to the opener', async () => {
    grants = [studentGrant(1), studentGrant(2), studentGrant(3)];
    deleteGrantAnswer = () => problem(503, 'SERVICE_UNAVAILABLE');
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    const opener = await removeButton(2);
    const dialog = await removeAndConfirm(user, 2);
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: t('access.remove.cancel') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });
});

describe('#389, CRS-038 for a teacher: the texts and the reach mark', () => {
  it('the teacher’s texts: a course grant reaches her own and shared chapters; a chapter it does not reach is marked', async () => {
    render(remote(i18n, '/courses/K/edit'));
    const rows = within(await orderList()).getAllByRole('listitem');
    expect(within(rows[1]!).getByText(t('foreign.outside'))).toBeTruthy();
    expect(screen.getByText(t('foreign.help'))).toBeTruthy();
    expect(screen.queryByText(t('foreign.helpAdmin'))).toBeNull();
    expect(await screen.findByText(t('access.intro'))).toBeTruthy();
    expect(screen.queryByText(t('access.introAdmin'))).toBeNull();
  });

  it('a grant an admin made does not change the teacher’s view: their own grants still do not reach the chapter', async () => {
    grants = [{ id: 'g1', courseId: 'K', target: { type: 'all-authenticated' }, createdByAdmin: true }];
    render(remote(i18n, '/courses/K/edit'));
    expect(await screen.findByText(t('access.byAdmin'))).toBeTruthy();
    const rows = within(await orderList()).getAllByRole('listitem');
    expect(within(rows[1]!).getByText(t('foreign.outside'))).toBeTruthy();
    expect(screen.getByText(t('foreign.help'))).toBeTruthy();
  });

  it('the course page asks for no grants (the mark comes from the course: grantingOwnerIds)', async () => {
    render(remote(i18n, '/courses/K'));
    const list = await screen.findByRole('list', { name: t('page.chapters') });
    expect(within(list).getByText(t('foreign.outside'))).toBeTruthy();
    expect(screen.getByText(t('foreign.help'))).toBeTruthy();
    await waitFor(() => expect(calls('GET', '/api/chapters/reading-progress').length).toBeGreaterThan(0));
    expect(calls('GET', '/api/courses/K/access-grants')).toHaveLength(0);
  });
});

describe('the course page (CRS-004, CRS-006)', () => {
  it('#389, #381: the reader invalidating the course progress key (another remote, the shell’s client) reads the progress again', async () => {
    const client = testQueryClient();
    render(remote(i18n, '/courses/K', client));
    await screen.findByRole('list', { name: t('page.chapters') });
    await waitFor(() => expect(calls('GET', '/api/chapters/reading-progress').length).toBeGreaterThan(0));
    const before = calls('GET', '/api/chapters/reading-progress').length;
    await act(() => client.invalidateQueries({ queryKey: [COURSE_PROGRESS_KEY] }));
    await waitFor(() => expect(calls('GET', '/api/chapters/reading-progress').length).toBeGreaterThan(before));
  });

  it('lists the chapters in order with links in the course; the owner gets the marks and "Upravit kurz"', async () => {
    render(remote(i18n, '/courses/K'));
    const list = await screen.findByRole('list', { name: t('page.chapters') });
    const links = within(list).getAllByRole('link');
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Mozeček', '/chapters/c1?course=K'],
      ['Mozkový kmen', '/chapters/c2?course=K'],
      ['Koncový mozek', '/chapters/c3?course=K'],
    ]);
    expect(within(list).getByText(t('foreign.outside'))).toBeTruthy();
    expect(screen.getByRole('link', { name: t('page.edit') }).getAttribute('href')).toBe('/courses/K/edit');
    expect(await screen.findByRole('link', { name: t('page.start', { name: 'Mozeček' }) })).toBeTruthy();
  });

  it('an empty course: an empty state that leads the owner to the editor', async () => {
    serverCourse = { ...baseCourse(), chapterIds: [], chapters: [] };
    render(remote(i18n, '/courses/K'));
    expect(await screen.findByText(t('page.empty.title'))).toBeTruthy();
    expect(screen.getByText(t('page.empty.teacher'))).toBeTruthy();
    expect(screen.queryByRole('list', { name: t('page.chapters') })).toBeNull();
  });
});

describe('#431 the editor names every co-owner from the course (CRS-033 owners)', () => {
  const named = (ids: string[], names: Record<string, string | null>) =>
    ids.map((id) => ({ id, name: names[id] ?? null }));
  const NAMES = { 'alice-sub': 'Alice Učitelová', 'eva-sub': 'Eva Spoluvlastnice', 'dana-sub': 'Dana Učitelová' };

  it('on open: a co-owner who is neither the creator nor the viewer is named, also on her "Odebrat" button', async () => {
    serverCourse = {
      ...baseCourse(),
      ownerIds: ['alice-sub', 'eva-sub'],
      owners: named(['alice-sub', 'eva-sub'], NAMES),
    };
    render(remote(i18n, '/courses/K/edit'));
    const owners = await screen.findByRole('list', { name: t('owners.list') });
    expect(owners.textContent).toContain('Eva Spoluvlastnice');
    expect(owners.textContent).not.toContain(t('owners.unknown', { tail: 'va-sub' }));
    expect(screen.getByRole('button', { name: t('owners.remove', { name: 'Eva Spoluvlastnice' }) })).toBeTruthy();
  });

  it('a picked co-owner stays named across the save; after a reload her name comes from the course alone', async () => {
    const user = userEvent.setup();
    putAnswer = (body) => {
      const ownerIds = (body['ownerIds'] as string[] | undefined) ?? (serverCourse['ownerIds'] as string[]);
      serverCourse = {
        ...serverCourse,
        ...body,
        ownerIds,
        owners: named(ownerIds, NAMES),
        version: Number(serverCourse['version']) + 1,
      };
      return json(serverCourse);
    };
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    await user.click(screen.getByRole('button', { name: t('owners.add') }));
    const dialog = await screen.findByRole('dialog', { name: t('owners.picker.title') });
    await user.type(within(dialog).getByRole('searchbox'), 'dan');
    await user.click(await within(dialog).findByRole('button', { name: /Dana Učitelová/ }));
    await user.click(within(dialog).getByRole('button', { name: t('owners.picker.pick') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await waitFor(() => expect(calls('PUT', '/api/courses/K')).toHaveLength(1));
    expect((await screen.findByRole('list', { name: t('owners.list') })).textContent).toContain('Dana Učitelová');
    // A reload: a new page knows nothing picked before – the names come from the course alone.
    cleanup();
    render(remote(i18n, '/courses/K/edit'));
    const owners = await screen.findByRole('list', { name: t('owners.list') });
    expect(owners.textContent).toContain('Dana Učitelová');
    expect(screen.getByRole('button', { name: t('owners.remove', { name: 'Dana Učitelová' }) })).toBeTruthy();
  });

  it('a co-owner without a name (never signed in, erased) keeps the neutral "Učitel …" label', async () => {
    serverCourse = {
      ...baseCourse(),
      ownerIds: ['alice-sub', 'ghost-000042'],
      owners: named(['alice-sub', 'ghost-000042'], NAMES),
    };
    render(remote(i18n, '/courses/K/edit'));
    const owners = await screen.findByRole('list', { name: t('owners.list') });
    expect(owners.textContent).toContain(t('owners.unknown', { tail: '000042' }));
    expect(owners.textContent).toContain('Alice Učitelová');
  });

  it('a co-owner picked on this page is named before the save (the picker overlay over the course’s names)', async () => {
    const user = userEvent.setup();
    serverCourse = { ...baseCourse(), owners: named(['alice-sub'], NAMES) };
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    await user.click(screen.getByRole('button', { name: t('owners.add') }));
    const dialog = await screen.findByRole('dialog', { name: t('owners.picker.title') });
    await user.type(within(dialog).getByRole('searchbox'), 'dan');
    await user.click(await within(dialog).findByRole('button', { name: /Dana Učitelová/ }));
    await user.click(within(dialog).getByRole('button', { name: t('owners.picker.pick') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Not saved yet: the course does not name her, the picker does.
    expect((await screen.findByRole('list', { name: t('owners.list') })).textContent).toContain('Dana Učitelová');
  });
  it('a save refused as a conflict: the re-read names a co-owner the other editor added (never picked here)', async () => {
    const user = userEvent.setup();
    putAnswer = () => {
      serverCourse = {
        ...baseCourse(),
        ownerIds: ['alice-sub', 'eva-sub'],
        owners: named(['alice-sub', 'eva-sub'], NAMES),
        version: 5,
      };
      return problem(409, 'VERSION_CONFLICT', { params: { currentVersion: 5 } });
    };
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    await user.type(screen.getByLabelText(new RegExp(t('editor.name'))), ' 2');
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
    await user.click(within(dialog).getByRole('button', { name: t('editor.conflict.reload') }));
    const owners = await screen.findByRole('list', { name: t('owners.list') });
    await waitFor(() => expect(within(owners).getAllByRole('listitem')).toHaveLength(2));
    expect(owners.textContent).toContain('Eva Spoluvlastnice');
    expect(owners.textContent).not.toContain(t('owners.unknown', { tail: 'va-sub' }));
    expect(screen.getByRole('button', { name: t('owners.remove', { name: 'Eva Spoluvlastnice' }) })).toBeTruthy();
  });

  it('the order of the name sources: the course’s current owners[].name over the creatorName snapshot', async () => {
    serverCourse = {
      ...baseCourse(),
      creatorId: 'eva-sub',
      creatorName: 'Eva Původní',
      ownerIds: ['alice-sub', 'eva-sub'],
      owners: named(['alice-sub', 'eva-sub'], NAMES),
    };
    render(remote(i18n, '/courses/K/edit'));
    const owners = await screen.findByRole('list', { name: t('owners.list') });
    expect(owners.textContent).toContain('Eva Spoluvlastnice');
    expect(owners.textContent).not.toContain('Eva Původní');
  });

  it('the order of the name sources: a teacher picked on this page keeps the picker’s name over the save answer’s', async () => {
    const user = userEvent.setup();
    putAnswer = (body) => {
      const ownerIds = (body['ownerIds'] as string[] | undefined) ?? (serverCourse['ownerIds'] as string[]);
      serverCourse = {
        ...serverCourse,
        ...body,
        ownerIds,
        owners: named(ownerIds, { ...NAMES, 'dana-sub': 'Dana Jinak' }),
        version: Number(serverCourse['version']) + 1,
      };
      return json(serverCourse);
    };
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    await user.click(screen.getByRole('button', { name: t('owners.add') }));
    const dialog = await screen.findByRole('dialog', { name: t('owners.picker.title') });
    await user.type(within(dialog).getByRole('searchbox'), 'dan');
    await user.click(await within(dialog).findByRole('button', { name: /Dana Učitelová/ }));
    await user.click(within(dialog).getByRole('button', { name: t('owners.picker.pick') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const reads = calls('GET', '/api/courses/K').length;
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await waitFor(() => expect(calls('PUT', '/api/courses/K')).toHaveLength(1));
    // The save's answer was taken and the course read again (its owners name her "Dana Jinak").
    await waitFor(() => expect(calls('GET', '/api/courses/K').length).toBeGreaterThan(reads));
    const owners = await screen.findByRole('list', { name: t('owners.list') });
    expect(owners.textContent).toContain('Dana Učitelová');
    expect(owners.textContent).not.toContain('Dana Jinak');
  });
});

describe('#441 a successful "Zkusit znovu" of the course grants keeps the keyboard in the section', () => {
  const heading = () => screen.getByRole('heading', { level: 2, name: t('access.title') });

  it('a retry pressed from the keyboard moves the focus to the heading of "Zpřístupnění", not to the page', async () => {
    grantsFail = true;
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    expect(await screen.findByText(t('access.error'))).toBeTruthy();
    grantsFail = false;
    grants = [{ id: 'g9', courseId: 'K', target: { type: 'all-authenticated' } }];
    screen.getByRole('button', { name: t('retry') }).focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText(t('access.target.all'))).toBeTruthy();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(heading());
  });

  it('a retry that fails again keeps the focus on "Zkusit znovu"; a later recovery by itself does not take it', async () => {
    grantsFail = true;
    const queryClient = testQueryClient();
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit', queryClient));
    expect(await screen.findByText(t('access.error'))).toBeTruthy();
    const retry = screen.getByRole('button', { name: t('retry') });
    retry.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(calls('GET', '/api/courses/K/access-grants')).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(retry);
    // The user clicks a blank spot of the page; later the list is read again by itself (window focus, invalidation).
    retry.blur();
    grantsFail = false;
    await act(() => queryClient.invalidateQueries());
    expect(await screen.findByText(new RegExp(t('access.empty.title')))).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(document.body);
  });

  it('a recovery in the background (the list read again by itself) leaves the focus where the user is', async () => {
    grantsFail = true;
    const queryClient = testQueryClient();
    render(remote(i18n, '/courses/K/edit', queryClient));
    expect(await screen.findByText(t('access.error'))).toBeTruthy();
    const add = screen.getByRole('button', { name: t('access.add') });
    add.focus();
    grantsFail = false;
    await act(() => queryClient.invalidateQueries());
    expect(await screen.findByText(new RegExp(t('access.empty.title')))).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(add);
  });

  /** Holds the next reads of the grants until `release` (React Query shows the retry as pending meanwhile). */
  let unhold: () => void = () => undefined;
  afterEach(() => unhold());
  const holdGrants = () => {
    const original = fetchSpy.getMockImplementation()!;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fetchSpy.mockImplementation(async (input, init) => {
      if (new URL(String(input), 'https://app').pathname === '/api/courses/K/access-grants') await gate;
      return original(input, init);
    });
    unhold = () => {
      release();
      fetchSpy.mockImplementation(original);
      unhold = () => undefined;
    };
    return unhold;
  };

  it('no focus while the retry is pending; the heading gets it once the grants are shown', async () => {
    grantsFail = true;
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    expect(await screen.findByText(t('access.error'))).toBeTruthy();
    const release = holdGrants();
    grantsFail = false;
    grants = [{ id: 'g9', courseId: 'K', target: { type: 'all-authenticated' } }];
    screen.getByRole('button', { name: t('retry') }).focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText(t('access.loading'))).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).not.toBe(heading());
    release();
    expect(await screen.findByText(t('access.target.all'))).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(heading()));
  });

  it('a retry that fails again after pending does not focus the heading; the keyboard goes to the new "Zkusit znovu"', async () => {
    grantsFail = true;
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    expect(await screen.findByText(t('access.error'))).toBeTruthy();
    const release = holdGrants();
    screen.getByRole('button', { name: t('retry') }).focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText(t('access.loading'))).toBeTruthy();
    release();
    expect(await screen.findByText(t('access.error'))).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).not.toBe(heading());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t('retry') }));
  });
});

/** #1050: the author closes the dialog of the ended sign-in, so the waiting request gets its 401; then signs in again. */
async function giveUpSigningIn() {
  await new Promise((resolve) => setTimeout(resolve, 100));
  getAuthClient().dismissReauthentication();
  await new Promise((resolve) => setTimeout(resolve, 100));
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'Alice Učitelová')).restore();
}

describe('a request that ends after the author left the page (#584)', () => {
  const lost = () => {
    throw new TypeError('Failed to fetch');
  };
  /** Holds the answer of `method path` until the returned function gives it. */
  async function hold(method: string, path: string, run: () => Promise<void>, away = '/courses/new') {
    const real = fetchSpy.getMockImplementation()!;
    let release!: (answer?: () => Response) => void;
    const gate = new Promise<(() => Response) | undefined>((resolve) => (release = resolve));
    fetchSpy.mockImplementation(async (input, init) => {
      if ((init?.method ?? 'GET') !== method || new URL(String(input), 'https://app').pathname !== path)
        return real(input, init);
      const answer = await gate;
      return answer ? answer() : real(input, init);
    });
    await run();
    await waitFor(() => expect(calls(method, path)).toHaveLength(1));
    await act(async () => void (await goTo(away)));
    vi.mocked(showToast).mockClear();
    await act(async () => {
      release(answer);
      await giveUpSigningIn();
    });
    fetchSpy.mockImplementation(real);
  }
  let answer: (() => Response) | undefined;
  beforeEach(() => {
    answer = undefined;
  });
  const toasts = () => vi.mocked(showToast).mock.calls;
  const toast = (tone: string, key: string, description: string) => [[{ tone, title: t(key), description }]];

  const create = async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/new'));
    await user.type(await screen.findByLabelText(new RegExp(t('editor.name'))), 'Hlava');
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
  };
  const save = async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await user.type(await screen.findByLabelText(new RegExp(t('editor.name'))), ' 2');
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
  };
  const remove = async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await user.click(await screen.findByRole('button', { name: t('editor.delete.button') }));
    const dialog = await screen.findByRole('alertdialog', { name: /^Smazat kurz „.+“\?$/ });
    await user.click(within(dialog).getByRole('button', { name: t('editor.delete.confirm') }));
  };

  it('creating: the author stays and the message names the course', async () => {
    await hold('POST', '/api/courses', create, '/courses');
    expect(currentLocation()).toBe('/courses');
    expect(toasts()).toStrictEqual(toast('success', 'editor.created', 'Hlava'));
  });

  it.each([
    ['saving', 'PUT', save, 'editor.saved'],
    ['deleting', 'DELETE', remove, 'editor.delete.done'],
  ])('%s: the author stays and the message names the course', async (_, method, run, key) => {
    await hold(method, '/api/courses/K', run);
    expect(currentLocation()).toBe('/courses/new');
    // A success names the course as it was sent.
    expect(toasts()).toStrictEqual(toast('success', key, method === 'PUT' ? 'Mozek 2' : 'Mozek'));
  });

  /** #1050: the save gets no answer and the check of it meets the ended sign-in. */
  const lostThenSignedOut = () => {
    fetchSpy.mockImplementation(async () => problem(401, 'UNAUTHENTICATED'));
    return lost();
  };

  it.each([
    [
      'a create already done, not named',
      'POST',
      '/api/courses',
      create,
      () => problem(409, 'REQUEST_ALREADY_DONE'),
      'left.createUnknown',
      'Hlava',
    ],
    ['a lost save, then signed out', 'PUT', '/api/courses/K', save, lostThenSignedOut, 'left.saveUnknown', 'Mozek 2'],
    ['a refused create', 'POST', '/api/courses', create, () => problem(422, 'X'), 'left.notCreated', 'Hlava'],
    ['a lost create', 'POST', '/api/courses', create, lost, 'left.createUnknown', 'Hlava'],
    ['a refused save', 'PUT', '/api/courses/K', save, () => problem(422, 'X'), 'left.notSaved', 'Mozek 2'],
    [
      'a conflicting save',
      'PUT',
      '/api/courses/K',
      save,
      () => problem(409, 'VERSION_CONFLICT'),
      'left.saveConflict',
      'Mozek 2',
    ],
    // The course is read again and is unchanged: nothing was saved (#635).
    ['a save met by an outage', 'PUT', '/api/courses/K', save, () => problem(503, 'X'), 'left.notSaved', 'Mozek 2'],
    ['a refused delete', 'DELETE', '/api/courses/K', remove, () => problem(403, 'X'), 'left.notDeleted', 'Mozek'],
    ['a lost delete', 'DELETE', '/api/courses/K', remove, lost, 'left.deleteUnknown', 'Mozek'],
  ])('%s: a warning says what is known', async (_, method, path, run, reply, key, name) => {
    answer = reply;
    const away = method === 'POST' ? '/courses' : '/courses/new';
    await hold(method, path, run, away);
    expect(currentLocation()).toBe(away);
    expect(toasts()).toStrictEqual(toast('warning', key, name));
  });
});

describe('the course editor: a rate-limited save and leaving with unsaved changes', () => {
  const name = () => screen.getByLabelText<HTMLInputElement>(new RegExp(t('editor.name')));
  const openEditor = async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    return user;
  };
  const backToList = () => screen.getByRole('link', { name: t('page.backToList') });
  const leaveDialog = () => screen.queryByRole('alertdialog', { name: t('editor.leave.title') });

  it('a 429 says the server is busy and keeps what was typed', async () => {
    putAnswer = () => new Response(null, { status: 429 });
    const user = await openEditor();
    await user.type(name(), ' 2');
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    expect(await screen.findByText(i18n.t('common:serverBusy'))).toBeTruthy();
    expect(name().value).toBe('Mozek 2');
  });

  it('asks after a changed name; stay keeps it, leave goes', async () => {
    const user = await openEditor();
    await user.type(name(), ' 2');
    await user.click(backToList());
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.leave.title') });
    await user.click(within(dialog).getByRole('button', { name: t('editor.leave.stay') }));
    expect(currentLocation()).toBe('/courses/K/edit');
    expect(name().value).toBe('Mozek 2');
    await user.click(backToList());
    await user.click(await screen.findByRole('button', { name: t('editor.leave.leave') }));
    await waitFor(() => expect(currentLocation()).toBe('/courses'));
  });

  it('asks after a changed order of chapters', async () => {
    const user = await openEditor();
    await user.click(screen.getByRole('button', { name: t('editor.chapters.down', { name: 'Mozeček' }) }));
    await user.click(backToList());
    expect(await screen.findByRole('alertdialog', { name: t('editor.leave.title') })).toBeTruthy();
  });

  it('asks on a new course with a typed name, not after creating it', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/new'));
    await user.type(await screen.findByLabelText(new RegExp(t('editor.name'))), 'Hlava');
    await user.click(backToList());
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.leave.title') });
    await user.click(within(dialog).getByRole('button', { name: t('editor.leave.stay') }));
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await waitFor(() => expect(currentLocation()).toBe('/courses/NEW/edit'));
  });

  it('does not ask without changes, nor after a save', async () => {
    const user = await openEditor();
    await user.click(backToList());
    expect(leaveDialog()).toBeNull();
    await waitFor(() => expect(currentLocation()).toBe('/courses'));
    cleanup();
    const again = await openEditor();
    await again.type(name(), ' 2 ');
    await again.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await waitFor(() => expect(name().value).toBe('Mozek 2'));
    await again.click(backToList());
    expect(leaveDialog()).toBeNull();
    await waitFor(() => expect(currentLocation()).toBe('/courses'));
  });
});

describe('the course editor: the save bar (#660)', () => {
  const bar = () => screen.getByRole('region', { name: t('editor.bar') });

  it('holds the way back, the course and the save; the delete stands apart at the end of the page', async () => {
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    expect(within(bar()).getByRole('link', { name: t('page.backToList') })).toBeTruthy();
    expect(within(bar()).getByRole('link', { name: t('editor.open') })).toBeTruthy();
    const save = within(bar()).getByRole('button', { name: t('editor.saveDraft') });
    expect(save.closest('form')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: t('page.backToList') })).toHaveLength(1);
    const remove = screen.getByRole('button', { name: t('editor.delete.button') });
    expect(bar().contains(remove)).toBe(false);
    expect(bar().compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a refused save says so in the bar', async () => {
    putAnswer = () => new Response(null, { status: 429 });
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    await user.type(screen.getByLabelText<HTMLInputElement>(new RegExp(t('editor.name'))), ' 2');
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    expect(await within(bar()).findByText(i18n.t('common:serverBusy'))).toBeTruthy();
  });
});

describe('the course editor: what counts as unsaved', () => {
  const name = () => screen.getByLabelText<HTMLInputElement>(new RegExp(t('editor.name')));
  const openEditor = async (queryClient = testQueryClient()) => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit', queryClient));
    await orderList();
    return user;
  };
  const backToList = () => screen.getByRole('link', { name: t('page.backToList') });
  const leaveDialog = () => screen.queryByRole('alertdialog', { name: t('editor.leave.title') });
  /** What a closed tab or the shell's tour would be told (the delete dialog covers the links). */
  const wouldAsk = () => !window.dispatchEvent(new Event(LEAVE_GUARD_CHECK_EVENT, { cancelable: true }));
  const addOwner = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: t('owners.add') }));
    const dialog = await screen.findByRole('dialog', { name: t('owners.picker.title') });
    await user.type(within(dialog).getByRole('searchbox'), 'dan');
    await user.click(await within(dialog).findByRole('button', { name: /Dana Učitelová/ }));
    await user.click(within(dialog).getByRole('button', { name: t('owners.picker.pick') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  };

  it('a changed description', async () => {
    const user = await openEditor();
    await user.type(screen.getByLabelText(t('editor.description')), 'Popis');
    expect(wouldAsk()).toBe(true);
  });

  it('#715: stored while the leave question is open, the author gets there', async () => {
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => (answer = resolve));
    const usual = putAnswer;
    putAnswer = (body) => gate.then(() => usual(body) as Response) as unknown as Response;
    const user = await openEditor();
    await user.type(name(), ' 2');
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await user.click(backToList());
    await screen.findByRole('alertdialog', { name: i18n.t('common:save.leave.title') });
    await act(async () => answer());
    await waitFor(() => expect(currentLocation()).toBe('/courses'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('a changed state', async () => {
    const user = await openEditor();
    await user.click(screen.getByRole('button', { name: new RegExp(t('editor.state')) }));
    await user.click(await screen.findByRole('option', { name: t('state.published') }));
    expect(wouldAsk()).toBe(true);
  });

  it('a changed set of owners, not their order', async () => {
    serverCourse = { ...baseCourse(), ownerIds: ['dana-sub', 'alice-sub'] };
    const user = await openEditor();
    await user.click(
      screen.getByRole('button', { name: t('owners.remove', { name: t('owners.unknown', { tail: 'na-sub' }) }) }),
    );
    expect(wouldAsk()).toBe(true);
    await addOwner(user);
    expect(wouldAsk()).toBe(false);
    await user.type(name(), ' 2');
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await waitFor(() => expect(calls('PUT', '/api/courses/K')).toHaveLength(1));
    expect(sent('PUT', '/api/courses/K')).not.toHaveProperty('ownerIds');
  });

  it('asks while a save runs; what was typed meanwhile stays and is unsaved afterwards', async () => {
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => (answer = resolve));
    const usual = putAnswer;
    putAnswer = (body) => gate.then(() => usual(body) as Response) as unknown as Response;
    const user = await openEditor();
    await user.type(name(), ' 2');
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    // #715: the save itself is unsaved work until the server has answered.
    expect(wouldAsk()).toBe(true);
    await user.type(name(), '3');
    await act(async () => answer());
    await waitFor(() => expect(wouldAsk()).toBe(true));
    expect(name().value).toBe('Mozek 23');
    await user.click(backToList());
    expect(leaveDialog()).toBeTruthy();
  });

  it('Enter pressed again while a save runs sends nothing more, so no conflict with itself', async () => {
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => (answer = resolve));
    const usual = putAnswer;
    putAnswer = (body) => gate.then(() => usual(body) as Response) as unknown as Response;
    const user = await openEditor();
    await user.type(name(), ' 2{Enter}');
    await waitFor(() => expect(calls('PUT', '/api/courses/K')).toHaveLength(1));
    await user.type(name(), '{Enter}');
    await act(async () => answer());
    await waitFor(() => expect(wouldAsk()).toBe(false));
    expect(calls('PUT', '/api/courses/K')).toHaveLength(1);
    // The next change is saved as usual.
    await user.type(name(), '3{Enter}');
    await waitFor(() => expect(calls('PUT', '/api/courses/K')).toHaveLength(2));
  });

  it('asks after a conflict, while the course is read again, and not once it is loaded (#635)', async () => {
    putAnswer = () => {
      serverCourse = { ...baseCourse(), name: 'Mozeček a kmen', version: 9 };
      return problem(409, 'VERSION_CONFLICT');
    };
    const client = testQueryClient();
    const user = await openEditor(client);
    await user.type(name(), ' 2');
    vi.spyOn(client, 'invalidateQueries').mockReturnValue(new Promise<void>(() => undefined));
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
    expect(wouldAsk()).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: t('editor.conflict.reload') }));
    await waitFor(() => expect(name().value).toBe('Mozeček a kmen'));
    expect(wouldAsk()).toBe(false);
  });

  it('asks again after a failed save', async () => {
    putAnswer = () => problem(503, 'SERVICE_UNAVAILABLE');
    const user = await openEditor();
    await user.type(name(), ' 2');
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await screen.findByRole('alert');
    expect(wouldAsk()).toBe(true);
  });

  it('does not ask between a created course and its page', async () => {
    const client = testQueryClient();
    vi.spyOn(client, 'invalidateQueries').mockReturnValue(new Promise<void>(() => undefined));
    const user = userEvent.setup();
    render(remote(i18n, '/courses/new', client));
    await user.type(await screen.findByLabelText(new RegExp(t('editor.name'))), 'Hlava');
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await waitFor(() => expect(client.invalidateQueries).toHaveBeenCalled());
    expect(wouldAsk()).toBe(false);
  });

  it('does not ask between a deleted course and the listing', async () => {
    const client = testQueryClient();
    const user = await openEditor(client);
    await user.type(name(), ' 2');
    vi.spyOn(client, 'invalidateQueries').mockReturnValue(new Promise<void>(() => undefined));
    await user.click(screen.getByRole('button', { name: t('editor.delete.button') }));
    await user.click(await screen.findByRole('button', { name: t('editor.delete.confirm') }));
    await waitFor(() => expect(client.invalidateQueries).toHaveBeenCalled());
    expect(wouldAsk()).toBe(false);
  });
});

describe('the course editor: what is typed while the course is created', () => {
  const name = () => screen.getByLabelText<HTMLInputElement>(new RegExp(t('editor.name')));
  const description = () => screen.getByLabelText<HTMLInputElement>(t('editor.description'));
  const heading = () => screen.getByRole('heading', { level: 1 }).textContent;
  const wouldAsk = () => !window.dispatchEvent(new Event(LEAVE_GUARD_CHECK_EVENT, { cancelable: true }));
  const created = () => screen.findByRole('button', { name: t('editor.saveDraft') });
  const go = (to: string | number) => act(async () => void (await goTo(to as string)));
  const real = fetchSpy.getMockImplementation()!;
  afterEach(() => void fetchSpy.mockImplementation(real));

  /** `/courses/new` with "Hlava" sent and the answer held until the returned function is called. */
  async function creating(path = '/courses/new') {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'POST') await gate;
      return real(input, init);
    });
    const user = userEvent.setup();
    render(remote(i18n, path));
    if (path !== '/courses/new') await user.click(await screen.findByRole('link', { name: t('list.create') }));
    await user.type(await screen.findByLabelText(new RegExp(t('editor.name'))), 'Hlava');
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await waitFor(() => expect(calls('POST', '/api/courses')).toHaveLength(1));
    return { user, answer: () => act(async () => release()) };
  }

  it('stays as an unsaved change of the created course, in the same form', async () => {
    const { user, answer } = await creating();
    const field = name();
    await user.type(field, ' a krk');
    await user.type(description(), 'Popis');
    await answer();
    await created();
    expect(currentLocation()).toBe('/courses/NEW/edit');
    expect(heading()).toBe(t('editor.editNamed', { name: 'Hlava' }));
    expect(name()).toBe(field);
    expect(name().value).toBe('Hlava a krk');
    expect(description().value).toBe('Popis');
    expect(wouldAsk()).toBe(true);
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await waitFor(() => expect(calls('PUT', '/api/courses/NEW')).toHaveLength(1));
    expect(sent('PUT', '/api/courses/NEW')).toMatchObject({ name: 'Hlava a krk', description: 'Popis', version: 1 });
    expect(calls('POST', '/api/courses')).toHaveLength(1);
  });

  it('without typing the created course has nothing unsaved, and Back skips the empty form', async () => {
    const { answer } = await creating('/courses');
    await answer();
    await created();
    expect(name().value).toBe('Hlava');
    expect(wouldAsk()).toBe(false);
    await go(-1);
    await waitFor(() => expect(currentLocation()).toBe('/courses'));
    await go(1);
    await created();
    expect(currentLocation()).toBe('/courses/NEW/edit');
    expect(name().value).toBe('Hlava');
  });

  it('a link to a fragment of the page keeps the form', async () => {
    const { user, answer } = await creating();
    await user.type(name(), ' 2');
    await go('/courses/new#main-content');
    expect(name().value).toBe('Hlava 2');
    await answer();
    await created();
    await user.type(name(), '3');
    await go('/courses/NEW/edit#main-content');
    expect(name().value).toBe('Hlava 23');
  });

  it('"New course" gives an empty form, another course its own, Back the created one', async () => {
    const { answer } = await creating();
    await answer();
    await created();
    await go('/courses/new');
    await screen.findByRole('button', { name: t('editor.saveDraft') });
    expect(name().value).toBe('');
    expect(heading()).toBe(t('editor.createTitle'));
    await go('/courses/K/edit');
    await waitFor(() => expect(name().value).toBe('Mozek'));
    await go('/courses/new');
    await screen.findByRole('button', { name: t('editor.saveDraft') });
    expect(name().value).toBe('');
    await go(-1);
    await waitFor(() => expect(name().value).toBe('Mozek'));
  });

  it('another course opened while the create runs is not replaced by its answer', async () => {
    const { answer } = await creating();
    await go('/courses/K/edit');
    await waitFor(() => expect(name().value).toBe('Mozek'));
    await answer();
    await waitFor(() => expect(vi.mocked(showToast)).toHaveBeenCalled());
    expect(currentLocation()).toBe('/courses/K/edit');
    expect(name().value).toBe('Mozek');
  });
});

describe('the course editor: a second submit and leaving while the create runs', () => {
  const name = () => screen.getByLabelText<HTMLInputElement>(new RegExp(t('editor.name')));
  const cancel = () => screen.getByRole('link', { name: t('page.backToList') });
  const leaveDialog = () => screen.queryByRole('alertdialog', { name: t('editor.leave.title') });
  const real = fetchSpy.getMockImplementation()!;
  afterEach(() => void fetchSpy.mockImplementation(real));

  /** `/courses/new` with "Hlava" sent and the answer held until the returned function is called. */
  async function creating() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'POST') await gate;
      return real(input, init);
    });
    const user = userEvent.setup();
    render(remote(i18n, '/courses/new'));
    await user.type(await screen.findByLabelText(new RegExp(t('editor.name'))), 'Hlava ');
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await waitFor(() => expect(calls('POST', '/api/courses')).toHaveLength(1));
    return { user, answer: () => act(async () => release()), release };
  }

  it('a submit as soon as the create has ended does not create a second course', async () => {
    const { release } = await creating();
    const form = name().closest('form')!;
    const button = form.querySelector('[data-pending]')!;
    // The first moment the form no longer says the create runs.
    const observer = new MutationObserver(() => {
      if (button.textContent?.includes(t('editor.pending'))) return;
      observer.disconnect();
      fireEvent.submit(form);
    });
    observer.observe(form, { subtree: true, childList: true, characterData: true, attributes: true });
    release();
    await screen.findByRole('button', { name: t('editor.saveDraft') });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls('POST', '/api/courses')).toHaveLength(1);
  });

  it('asks before what was typed after sending is left, and staying keeps it', async () => {
    const { user, answer } = await creating();
    await user.type(name(), 'a krk');
    await user.click(cancel());
    const dialog = await screen.findByRole('alertdialog', { name: i18n.t('common:save.leave.title') });
    await user.click(within(dialog).getByRole('button', { name: t('editor.leave.stay') }));
    expect(currentLocation()).toBe('/courses/new');
    await answer();
    await screen.findByRole('button', { name: t('editor.saveDraft') });
    expect(name().value).toBe('Hlava a krk');
  });

  it('#715: asks while the create runs; once it is stored the question goes and the author gets there', async () => {
    const { user, answer } = await creating();
    await user.click(cancel());
    const dialog = await screen.findByRole('alertdialog', { name: i18n.t('common:save.leave.title') });
    expect(within(dialog).getByText(i18n.t('common:save.leave.text'))).toBeTruthy();
    expect(currentLocation()).toBe('/courses/new');
    await answer();
    await waitFor(() => expect(currentLocation()).toBe('/courses'));
    expect(leaveDialog()).toBeNull();
  });
});

describe('the course editor: a lost answer, a repeated create and the focus (#635, #646)', () => {
  const name = () => screen.getByLabelText<HTMLInputElement>(new RegExp(t('editor.name')));
  const real = fetchSpy.getMockImplementation()!;
  afterEach(() => void fetchSpy.mockImplementation(real));
  const press = (user: ReturnType<typeof userEvent.setup>, label: string) =>
    user.click(screen.getByRole('button', { name: t(label) }));
  const openEditor = async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    return user;
  };
  /** The next PUT is stored and its answer lost; `readable` = the course can be read after it. */
  const loseSave = (readable = true) => {
    let lose = true;
    let down = !readable;
    putAnswer = (body) => {
      serverCourse = { ...serverCourse, ...body, version: Number(serverCourse['version']) + 1 };
      if (!lose) return json(serverCourse);
      lose = false;
      throw new TypeError('Failed to fetch');
    };
    fetchSpy.mockImplementation(async (input, init) => {
      if (!lose && down && (init?.method ?? 'GET') === 'GET' && String(input).endsWith('/api/courses/K')) {
        down = false;
        return problem(503, 'X');
      }
      return real(input, init);
    });
  };

  it('a stored save without an answer is done: no conflict', async () => {
    loseSave();
    const user = await openEditor();
    await user.type(name(), ' 2');
    await press(user, 'editor.saveDraft');
    await waitFor(() => expect(calls('GET', '/api/courses/K').length).toBeGreaterThan(2));
    expect(screen.queryByRole('alert')).toBeNull();
    await user.type(name(), '3');
    await press(user, 'editor.saveDraft');
    await waitFor(() => expect(calls('PUT', '/api/courses/K')).toHaveLength(2));
    expect(sent('PUT', '/api/courses/K', 1)['version']).toBe(5);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('a 500 on saving says the fault is ours and that it is not known whether it was saved (#723)', async () => {
    putAnswer = () => problem(500, 'INTERNAL_ERROR');
    const user = await openEditor();
    await user.type(name(), ' 2');
    await press(user, 'editor.saveDraft');
    expect((await screen.findByRole('alert')).textContent).toBe(i18n.t('common:saveServerFault'));
  });

  it('when the course cannot be read either, the next save looks first and goes over the stored version', async () => {
    loseSave(false);
    const user = await openEditor();
    await user.type(name(), ' 2');
    await press(user, 'editor.saveDraft');
    expect((await screen.findByRole('alert')).textContent).toBe(t('editor.saveUnknown.text'));
    await user.type(name(), '3');
    await press(user, 'editor.saveDraft');
    await waitFor(() => expect(calls('PUT', '/api/courses/K')).toHaveLength(2));
    expect(sent('PUT', '/api/courses/K', 1)).toMatchObject({ name: 'Mozek 23', version: 5 });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('a stored save without an answer, then the fields put back: that is still sent', async () => {
    loseSave(false);
    const user = await openEditor();
    await user.type(name(), ' 2');
    await press(user, 'editor.saveDraft');
    await screen.findByRole('alert');
    await user.type(name(), '{Backspace}{Backspace}');
    await press(user, 'editor.saveDraft');
    await waitFor(() => expect(calls('PUT', '/api/courses/K')).toHaveLength(2));
    expect(sent('PUT', '/api/courses/K', 1)).toMatchObject({ name: 'Mozek', version: 5 });
  });

  it('a lost answer and other owners on the server than were sent: a conflict, not saved', async () => {
    serverCourse = { ...baseCourse(), ownerIds: ['dana-sub', 'alice-sub'] };
    putAnswer = (body) => {
      serverCourse = { ...serverCourse, name: body['name'], version: Number(serverCourse['version']) + 1 };
      throw new TypeError('Failed to fetch');
    };
    const user = await openEditor();
    await user.click(
      screen.getByRole('button', { name: t('owners.remove', { name: t('owners.unknown', { tail: 'na-sub' }) }) }),
    );
    await user.type(name(), ' 2');
    await press(user, 'editor.saveDraft');
    expect(await screen.findByRole('alertdialog', { name: t('editor.conflict.title') })).toBeTruthy();
  });

  it('a save without a change sends nothing', async () => {
    const user = await openEditor();
    await press(user, 'editor.saveDraft');
    await user.type(name(), ' ');
    await press(user, 'editor.saveDraft');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls('PUT', '/api/courses/K')).toHaveLength(0);
  });

  it('a changed state is part of what was sent: leaving asks while its save runs', async () => {
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => (answer = resolve));
    const usual = putAnswer;
    putAnswer = (body) => gate.then(() => usual(body) as Response) as unknown as Response;
    const user = await openEditor();
    await user.click(screen.getByRole('button', { name: new RegExp(t('editor.state')) }));
    await user.click(await screen.findByRole('option', { name: t('state.published') }));
    await press(user, 'editor.publish');
    expect(window.dispatchEvent(new Event(LEAVE_GUARD_CHECK_EVENT, { cancelable: true }))).toBe(false);
    // A reload would drop the request.
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
    await act(async () => answer());
  });

  it('a create without an answer, then a changed name: one course, and the change is its edit', async () => {
    let lose = true;
    let course: Record<string, unknown> = {};
    fetchSpy.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'https://app').pathname;
      const method = init?.method ?? 'GET';
      const body = () => JSON.parse(String(init?.body)) as Record<string, unknown>;
      // The same key answers with what was stored first.
      if (method === 'POST' && path === '/api/courses') {
        course.id ??= (course = { ...baseCourse(), id: 'NEW', version: 1, state: 'draft', ...body() }).id;
        if (lose) {
          lose = false;
          throw new TypeError('Failed to fetch');
        }
        return json(course, 201);
      }
      if (path === '/api/courses/NEW')
        return json(method === 'PUT' ? (course = { ...course, ...body(), version: 2 }) : course);
      return real(input, init);
    });
    const user = userEvent.setup();
    render(remote(i18n, '/courses/new'));
    await user.type(await screen.findByLabelText(new RegExp(t('editor.name'))), 'Hlava');
    await press(user, 'editor.saveDraft');
    await screen.findByRole('alert');
    await user.type(name(), ' a krk');
    await press(user, 'editor.saveDraft');
    await waitFor(() => expect(currentLocation()).toBe('/courses/NEW/edit'));
    await waitFor(() => expect(calls('PUT', '/api/courses/NEW')).toHaveLength(1));
    expect(sent('POST', '/api/courses', 1)).toEqual(sent('POST', '/api/courses', 0));
    expect(sent('PUT', '/api/courses/NEW')).toEqual({
      name: 'Hlava a krk',
      description: null,
      chapterIds: [],
      state: 'draft',
      version: 1,
    });
    expect(name().value).toBe('Hlava a krk');
  });

  it('a repeat answered REQUEST_ALREADY_DONE: the made course is read, the change is its edit (#737)', async () => {
    let lose = true;
    let course: Record<string, unknown> = {};
    fetchSpy.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'https://app').pathname;
      const method = init?.method ?? 'GET';
      const body = () => JSON.parse(String(init?.body)) as Record<string, unknown>;
      // The same key answers with what was stored first.
      if (method === 'POST' && path === '/api/courses') {
        course.id ??= (course = { ...baseCourse(), id: 'NEW', version: 1, state: 'draft', ...body() }).id;
        if (lose) {
          lose = false;
          throw new TypeError('Failed to fetch');
        }
        const done = { type: 'x', title: 'x', status: 409, code: 'REQUEST_ALREADY_DONE', params: { id: 'NEW' } };
        return json(done, 409);
      }
      if (path === '/api/courses/NEW')
        return json(method === 'PUT' ? (course = { ...course, ...body(), version: 2 }) : course);
      return real(input, init);
    });
    const user = userEvent.setup();
    render(remote(i18n, '/courses/new'));
    await user.type(await screen.findByLabelText(new RegExp(t('editor.name'))), 'Hlava');
    await press(user, 'editor.saveDraft');
    await screen.findByRole('alert');
    await user.type(name(), ' a krk');
    await press(user, 'editor.saveDraft');
    await waitFor(() => expect(currentLocation()).toBe('/courses/NEW/edit'));
    await waitFor(() => expect(calls('PUT', '/api/courses/NEW')).toHaveLength(1));
    expect(sent('POST', '/api/courses', 1)).toEqual(sent('POST', '/api/courses', 0));
    expect(sent('PUT', '/api/courses/NEW')).toEqual({
      name: 'Hlava a krk',
      description: null,
      chapterIds: [],
      state: 'draft',
      version: 1,
    });
    expect(name().value).toBe('Hlava a krk');
  });

  it.each([200, 409])('#559: after a save answered %d the course page’s old copy is gone', async (status) => {
    if (status === 409) putAnswer = () => problem(409, 'VERSION_CONFLICT');
    const client = testQueryClient();
    const listKey = ['/api/courses', { page: 0 }];
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit', client));
    await orderList();
    client.setQueryData(getGetCourseQueryKey('K'), baseCourse() as never);
    client.setQueryData(listKey, { elements: [] });
    await user.type(name(), ' 2');
    await press(user, 'editor.saveDraft');
    await waitFor(() => expect(client.getQueryData(getGetCourseQueryKey('K'))).toBeUndefined());
    expect(client.getQueryData(listKey)).toBeUndefined();
  });

  it('a create without an answer, changed by someone else since: a conflict over version 1, the text stays', async () => {
    let lose = true;
    let course: Record<string, unknown> = {};
    fetchSpy.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'https://app').pathname;
      const method = init?.method ?? 'GET';
      if (method === 'POST' && path === '/api/courses') {
        course = { ...baseCourse(), id: 'NEW', version: 1, ...(JSON.parse(String(init?.body)) as object) };
        if (lose) {
          lose = false;
          throw new TypeError('Failed to fetch');
        }
        return json(course, 201);
      }
      if (path === '/api/courses/NEW')
        return method === 'PUT' ? problem(409, 'VERSION_CONFLICT') : json({ ...course, name: 'Od Dany', version: 2 });
      return real(input, init);
    });
    const user = userEvent.setup();
    render(remote(i18n, '/courses/new'));
    await user.type(await screen.findByLabelText(new RegExp(t('editor.name'))), 'Hlava');
    await press(user, 'editor.saveDraft');
    await screen.findByRole('alert');
    await user.type(name(), ' a krk');
    await press(user, 'editor.saveDraft');
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
    expect(sent('PUT', '/api/courses/NEW')['version']).toBe(1);
    expect(name().value).toBe('Hlava a krk');
    await user.click(within(dialog).getByRole('button', { name: t('editor.conflict.reload') }));
    await waitFor(() => expect(name().value).toBe('Od Dany'));
  });

  it('#660: the focus on "Zpět na kurzy" stays when the create ends', async () => {
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => (answer = resolve));
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'POST') await gate;
      return real(input, init);
    });
    const user = userEvent.setup();
    render(remote(i18n, '/courses/new'));
    await user.type(await screen.findByLabelText(new RegExp(t('editor.name'))), 'Hlava');
    await press(user, 'editor.saveDraft');
    const back = screen.getByRole('link', { name: t('page.backToList') });
    back.focus();
    await act(async () => answer());
    await screen.findByRole('button', { name: t('editor.saveDraft') });
    expect(document.activeElement).toBe(back);
    expect(screen.getByRole('link', { name: t('editor.open') })).toBeTruthy();
    // It stays in sight on a phone too: a narrow bar does not move it to the menu, where the keyboard would lose it.
    await user.click(screen.getByRole('button', { name: i18n.t('common:saveBar.more') }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([t('editor.open')]);
  });
});

describe('a read in the background never takes the editor and its typed text away (#635)', () => {
  const real = fetchSpy.getMockImplementation()!;
  afterEach(() => void fetchSpy.mockImplementation(real));

  it.each([503, 404, 403])('after a conflict the read is answered %d: the form and the dialog stay', async (status) => {
    let conflicted = false;
    fetchSpy.mockImplementation(async (input, init) => {
      if (conflicted && (init?.method ?? 'GET') === 'GET' && String(input).endsWith('/api/courses/K'))
        return problem(status, 'X');
      return real(input, init);
    });
    putAnswer = () => {
      conflicted = true;
      return problem(409, 'VERSION_CONFLICT');
    };
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    await user.type(screen.getByLabelText(new RegExp(t('editor.name'))), ' 2');
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('editor.conflict.title') });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.queryByText(t('editor.notOwner.title'))).toBeNull();
    // "Načíst aktuální verzi" fails too: it says so and can be pressed again.
    await user.click(within(dialog).getByRole('button', { name: t('editor.conflict.reload') }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: t('editor.conflict.back') }));
    expect(screen.getByLabelText(new RegExp(t('editor.name')))).toHaveProperty('value', 'Mozek 2');
  });
});

describe('the heading after a save', () => {
  const real = fetchSpy.getMockImplementation()!;
  afterEach(() => void fetchSpy.mockImplementation(real));

  it('takes the saved name at once, without waiting for the read', async () => {
    let saved = false;
    fetchSpy.mockImplementation(async (input, init) => {
      if (saved && (init?.method ?? 'GET') === 'GET') await new Promise(() => undefined);
      if (init?.method === 'PUT') saved = true;
      return real(input, init);
    });
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    await user.type(screen.getByLabelText(new RegExp(t('editor.name'))), ' 2');
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    expect(
      await screen.findByRole('heading', { level: 1, name: t('editor.editNamed', { name: 'Mozek 2' }) }),
    ).toBeTruthy();
  });
});

describe('the browser’s Back leaving the course editor', () => {
  it('asks; staying keeps the form, leaving goes back', async () => {
    const user = userEvent.setup();
    render(browserRemote(i18n, '/courses'));
    await act(async () => void (await goTo('/courses/K/edit')));
    await orderList();
    const description = screen.getByLabelText<HTMLInputElement>(t('editor.description'));
    await user.type(description, 'Popis');
    const dialog = () => screen.findByRole('alertdialog', { name: t('editor.leave.title') });
    await browserStep(-1);
    await user.click(within(await dialog()).getByRole('button', { name: t('editor.leave.stay') }));
    expect(currentLocation()).toBe('/courses/K/edit');
    expect(window.location.pathname).toBe('/courses/K/edit');
    expect(description.value).toBe('Popis');

    await browserStep(-1);
    await user.click(within(await dialog()).getByRole('button', { name: t('editor.leave.leave') }));
    await waitFor(() => expect(currentLocation()).toBe('/courses'));
    expect(window.location.pathname).toBe('/courses');
  });
});

describe('#638: a delete or a removal without an answer is not called a failure', () => {
  const answers = [
    [
      'no answer',
      (): Response => {
        throw new TypeError('Failed to fetch');
      },
    ],
    ['an outage', () => problem(503, 'SERVICE_UNAVAILABLE')],
  ] as const;
  const usual = fetchSpy.getMockImplementation()!;
  afterEach(() => void fetchSpy.mockImplementation(usual));

  it.each(answers)('deleting the course, %s: the dialog says how to find out', async (_, answer) => {
    fetchSpy.mockImplementation(async (input, init) => (init?.method === 'DELETE' ? answer() : usual(input, init)));
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await user.click(await screen.findByRole('button', { name: t('editor.delete.button') }));
    const dialog = await screen.findByRole('alertdialog', { name: /^Smazat kurz „.+“\?$/ });
    await user.click(within(dialog).getByRole('button', { name: t('editor.delete.confirm') }));
    const said = await within(dialog).findByRole('alert');
    expect(said.textContent).toBe(`${t('left.deleteUnknown')}. ${t('left.checkState')}`);
  });

  it.each(answers)('removing a grant of the course, %s: the dialog says how to find out', async (_, answer) => {
    grants = [{ id: 'g1', courseId: 'K', target: { type: 'all-authenticated' } }];
    deleteGrantAnswer = answer;
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    const label = t('access.remove.label', { target: t('access.target.all') });
    await user.click(await screen.findByRole('button', { name: label }));
    const dialog = await screen.findByRole('alertdialog', { name: t('access.remove.title') });
    await user.click(within(dialog).getByRole('button', { name: t('access.remove.confirm') }));
    const said = await within(dialog).findByRole('alert');
    expect(said.textContent).toBe(`${t('access.remove.unknown')}. ${t('left.checkState')}`);
  });
});

describe('#664 the description of a course has several lines', () => {
  const description = () => screen.getByLabelText<HTMLTextAreaElement>(t('editor.description'));

  it('is a field of several lines within 2,000 characters, and its line breaks are sent', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    expect(description().tagName).toBe('TEXTAREA');
    expect(description().rows).toBe(4);
    expect(description().maxLength).toBe(2000);
    await user.type(description(), 'První{Enter}{Enter}Druhá');
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await waitFor(() => expect(calls('PUT', '/api/courses/K')).toHaveLength(1));
    expect(sent('PUT', '/api/courses/K')['description']).toBe('První\n\nDruhá');
  });

  it('the course page shows the text with its breaks', async () => {
    serverCourse = { ...baseCourse(), description: 'První\n\nDruhá' };
    render(remote(i18n, '/courses/K'));
    const text = await screen.findByText((_, node) => node?.tagName === 'P' && node.textContent === 'První\n\nDruhá');
    expect(text.className).toContain('lines');
  });

  it('the list keeps the breaks and leaves out the empty lines, which would take its two lines', async () => {
    listed = [{ ...baseCourse(), chapters: undefined, description: 'První\n \n\nDruhá\nTřetí' }];
    render(remote(i18n, '/courses'));
    const list = await screen.findByRole('list', { name: t('list.title') });
    const text = within(list).getByText(
      (_, node) => node?.tagName === 'SPAN' && node.textContent === 'První\nDruhá\nTřetí',
    );
    expect(text.className).toContain('lines');
  });
});

describe('#664 an empty name is a reason in the save bar', () => {
  const nameField = () => screen.getByLabelText<HTMLInputElement>(new RegExp(t('editor.name')));
  const bar = () => screen.getByRole('region', { name: t('editor.bar') });

  it('says it in the bar, takes the keyboard there, and its link leads to the field', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    await user.clear(nameField());
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    const alert = await within(bar()).findByRole('alert');
    expect(alert.textContent).toContain(t('left.notSaved'));
    expect(calls('PUT', '/api/courses/K')).toHaveLength(0);
    await waitFor(() => expect(document.activeElement?.contains(alert)).toBe(true));
    const link = within(alert).getByRole('link', { name: t('editor.nameRequired') });
    expect(link.getAttribute('href')).toBe('#course-name');
    await user.click(link);
    expect(document.activeElement).toBe(nameField());
    expect(currentLocation()).toBe('/courses/K/edit');
    // A second press says it again.
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await waitFor(() => expect(document.activeElement?.contains(within(bar()).getByRole('alert'))).toBe(true));
    await user.type(nameField(), 'Mozek');
    expect(within(bar()).queryByRole('alert')).toBeNull();
    expect(nameField().getAttribute('aria-invalid')).toBeNull();
  });

  it('a new course says it was not created', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/new'));
    await user.click(await screen.findByRole('button', { name: t('editor.saveDraft') }));
    expect((await within(bar()).findByRole('alert')).textContent).toContain(t('left.notCreated'));
  });
});

describe('#664 what stands around the save bar', () => {
  const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  it('the access comes below the bar and says it is saved at once; deleting is last', async () => {
    render(remote(i18n, '/courses/K/edit'));
    await orderList();
    const access = await screen.findByRole('region', { name: t('access.title') });
    const bar = screen.getByRole('region', { name: t('editor.bar') });
    const remove = screen.getByRole('button', { name: t('editor.delete.button') });
    expect(follows(bar, access)).toBe(true);
    expect(follows(access, remove)).toBe(true);
    expect(access.textContent).toContain(t('access.savedAtOnce'));
    expect(access.textContent).toContain(t('access.delay'));
    // The owners are saved with the course: they are in the form, above the bar.
    const owners = screen.getByRole('region', { name: t('owners.title') });
    expect(owners.closest('form')).not.toBeNull();
    expect(follows(owners, bar)).toBe(true);
    expect(screen.getByRole('heading', { level: 2, name: t('editor.chapters.title', { count: 3 }) })).toBeTruthy();
  });

  it('the chapters stand on the line of the course page, numbered', async () => {
    render(remote(i18n, '/courses/K/edit'));
    const rows = within(await orderList()).getAllByRole('listitem');
    expect(rows.map((row) => row.querySelector('[aria-hidden="true"]')?.textContent)).toEqual(['1', '2', '3']);
    expect(rows.every((row) => row.getAttribute('draggable') === 'true')).toBe(true);
  });
});

describe('one request per press, and a refusal is said', () => {
  const pressedTwice = async (name: string) => {
    const button = () => within(screen.getByRole('alertdialog')).getByRole('button', { name });
    const writes = heldWrites();
    fireEvent.click(button());
    fireEvent.click(button());
    await waitFor(() => expect(writes.sent).toHaveLength(1));
    await writes.refuse();
    expect(await screen.findByText(i18n.t('errors:NOT_PERMITTED'))).toBeTruthy();
    expect(writes.sent).toHaveLength(1);
    await waitFor(() => expect(button().getAttribute('data-pending')).toBeNull());
    fireEvent.click(button());
    await waitFor(() => expect(writes.sent).toHaveLength(2));
    await writes.refuse();
  };

  it('deleting the course', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await user.click(await screen.findByRole('button', { name: t('editor.delete.button') }));
    await screen.findByRole('alertdialog');
    await pressedTwice(t('editor.delete.confirm'));
  });

  it('removing a grant', async () => {
    grants = [{ id: 'g1', courseId: 'K', target: { type: 'all-authenticated' } }];
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    const label = t('access.remove.label', { target: t('access.target.all') });
    await user.click(await screen.findByRole('button', { name: label }));
    await screen.findByRole('alertdialog');
    await pressedTwice(t('access.remove.confirm'));
  });
});
