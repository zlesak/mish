// @vitest-environment jsdom
// "Změnit vlastníka" of a chapter (#113, M2-13): the administrator's button in the reader, the picker of known teachers,
// the confirmation, the request (ownerId + version) and the refusal of a non-teacher.
import { act, cleanup, configure, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import { onlineManager } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { onTestFinished, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Chapter } from '@mish/api-client/chapters';
import { ChangeOwner } from '../../src/reader/ChangeOwner';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, testQueryClient } from '../render';

const chapter = {
  id: 'c1',
  name: 'Stehenní kost',
  version: 5,
  state: 'published',
  ownerId: 'alice-sub',
  modelIds: [],
  content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Text.' } }] },
};
const teachers = {
  elements: [
    { id: 'alice-sub', name: 'Alice Nováková', roles: ['teacher'], lastSeen: '2026-11-29T10:00:00Z' },
    { id: 'dana-sub', name: 'Dana Svobodová', roles: ['teacher'], lastSeen: '2026-11-29T10:00:00Z' },
  ],
  page: 0,
  size: 50,
  totalElements: 2,
  totalPages: 1,
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
/** The server's chapter where a test changes it; `down`: nothing answers but the teachers. */
let stored: typeof chapter | undefined;
let down = false;
/** Holds the reads of the chapter until the test lets them go. */
let held: Promise<void> | undefined;
let refuse = false;
/** Holds the first page of teachers until the test lets it go. */
let heldTeachers: Promise<void> | undefined;
/** The teachers listed, when not both. */
let listed: typeof teachers | undefined;
/** The list of teachers is refused. */
let usersRefused = false;
/** The list of teachers says 102; its second page fails. */
let morePagesFail = false;
let keepRefused: string | null = null;
/** How many courses hold the chapter. */
let courses = 0;
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const key = `${init?.method ?? 'GET'} ${url.pathname}`;
  if (key === 'GET /api/users') {
    await heldTeachers;
    if (usersRefused) return json({ type: 'about:blank', title: 'x', status: 403, code: 'NOT_PERMITTED' }, 403);
    if (listed) return json(listed);
  }
  if (stored) {
    if (down && url.pathname !== '/api/users') return json({ status: 503, code: 'SERVICE_UNAVAILABLE' }, 503);
    if (key === 'GET /api/chapters/c1') {
      await held;
      return json(stored);
    }
    if (key === 'PUT /api/chapters/c1/owner') {
      const body = JSON.parse(String(init?.body)) as { ownerId: string; version: number };
      if (body.version !== stored.version)
        return json({ type: 'about:blank', title: 'x', status: 409, code: 'VERSION_CONFLICT' }, 409);
      stored = { ...stored, ownerId: body.ownerId, version: stored.version + 1 };
      return json(stored);
    }
  }
  if (key === 'GET /api/courses') return json({ total: courses, page: 0, elements: [] });
  if (key === 'GET /api/chapters/c1') return json(chapter);
  if (key === 'GET /api/users' && morePagesFail)
    return url.searchParams.get('page') === null
      ? json({ ...teachers, total: 102 })
      : json({ status: 503, code: 'SERVICE_UNAVAILABLE' }, 503);
  if (key === 'GET /api/users')
    // users.yaml `q` maxLength 100 (apps/api queryText(100)): a longer one is refused.
    return (url.searchParams.get('q') ?? '').length > 100
      ? json({ type: '/problems/request-invalid', title: 'x', status: 400, code: 'REQUEST_INVALID' }, 400)
      : json(teachers);
  if (key === 'PUT /api/chapters/c1/owner' && keepRefused)
    return json(
      {
        type: '/problems/validation',
        title: 'x',
        status: 422,
        code: 'VALIDATION_FAILED',
        errors: [{ pointer: '/keepPreviousOwnerAs', code: keepRefused }],
      },
      422,
    );
  if (key === 'PUT /api/chapters/c1/owner')
    return refuse
      ? json(
          {
            type: '/problems/validation',
            title: 'x',
            status: 422,
            code: 'VALIDATION_FAILED',
            errors: [{ pointer: '/ownerId', code: 'OWNER_NOT_TEACHER' }],
          },
          422,
        )
      : json({ ...chapter, ownerId: 'dana-sub', version: 6 });
  return json({ type: 'about:blank', title: 'Not found', status: 404, code: 'NOT_FOUND' }, 404);
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('carol-sub', ['student', 'admin'], 'carol')).restore();
  i18n = await loadI18n();
  // The dialogs are lazy chunks; loaded here once, so the tests' waits measure the page, not the module import.
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/select-dialog')]);
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => cleanup());
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`chapters:${key}`, options);
const puts = () => fetchSpy.mock.calls.filter(([, init]) => init?.method === 'PUT');

async function pickDana(user: ReturnType<typeof userEvent.setup>, client?: QueryClient) {
  render(remote(i18n, '/chapters/c1', client));
  await user.click(await screen.findByRole('button', { name: t('owner.button') }));
  const picker = await screen.findByRole('dialog', { name: t('owner.title', { name: 'Stehenní kost' }) });
  await user.click(await within(picker).findByRole('button', { name: /Dana Svobodová/ }));
  await user.click(within(picker).getByRole('button', { name: t('owner.pick') }));
  return screen.findByRole('alertdialog', { name: t('owner.confirm.title') });
}

// The first render and the first open dialogs (React Aria, jsdom) are cold code: hundreds of ms on a fast machine,
// seconds on a 2-core CI runner. Done once here (own hook timeout 60 s), so the first test's timeout measures the page.
beforeAll(async () => {
  // Waits here may take seconds on a cold CI runner; the warm-up asserts nothing about speed.
  const previous = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: 30_000 });
  try {
    await pickDana(userEvent.setup());
    cleanup();
  } finally {
    configure({ asyncUtilTimeout: previous });
  }
}, 60_000);

describe('chapter: change owner (admin)', () => {
  it('lists teachers, confirms, then sends the new ownerId with the current version', async () => {
    const user = userEvent.setup();
    const confirm = await pickDana(user);
    expect(
      within(confirm).getByText(t('owner.confirm.text', { name: 'Stehenní kost', owner: 'Dana Svobodová' })),
    ).toBeTruthy();
    expect(fetchSpy.mock.calls.map(([u]) => String(u)).find((u) => u.includes('/api/users'))).toContain('role=teacher');
    expect(puts()).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: t('owner.confirm.button') }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(JSON.parse(String(puts()[0]![1]?.body))).toEqual({ ownerId: 'dana-sub', version: 5 });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('a 422 OWNER_NOT_TEACHER stays in the dialog with the reason', async () => {
    refuse = true;
    const user = userEvent.setup();
    const confirm = await pickDana(user);
    await user.click(within(confirm).getByRole('button', { name: t('owner.confirm.button') }));
    expect((await within(confirm).findByRole('alert')).textContent).toBe(t('owner.notTeacher'));
    refuse = false;
  });
});

describe('ADR 0010 O5 (#394): keep the previous owner as a co-author', () => {
  it('the option is off by default (nothing extra is sent); ticked, the text says so and keepPreviousOwnerAs is edit', async () => {
    const user = userEvent.setup();
    const confirm = await pickDana(user);
    const box = within(confirm).getByRole('checkbox', { name: t('owner.keep.label') });
    expect((box as HTMLInputElement).checked).toBe(false);
    await user.click(box);
    expect((box as HTMLInputElement).checked).toBe(true);
    expect(
      within(confirm).getByText(t('owner.confirm.textKeep', { name: 'Stehenní kost', owner: 'Dana Svobodová' })),
    ).toBeTruthy();
    const before = puts().length;
    await user.click(within(confirm).getByRole('button', { name: t('owner.confirm.button') }));
    await waitFor(() => expect(puts()).toHaveLength(before + 1));
    expect(JSON.parse(String(puts().at(-1)![1]?.body))).toEqual({
      ownerId: 'dana-sub',
      version: 5,
      keepPreviousOwnerAs: 'edit',
    });
  });

  it('a new pick after "Zpět" starts with the option off: the current owner picked → no keep text, nothing extra sent', async () => {
    const user = userEvent.setup();
    const confirm = await pickDana(user);
    await user.click(within(confirm).getByRole('checkbox', { name: t('owner.keep.label') }));
    await user.click(within(confirm).getByRole('button', { name: t('owner.confirm.back') }));
    const picker = await screen.findByRole('dialog', { name: t('owner.title', { name: 'Stehenní kost' }) });
    await user.click(await within(picker).findByRole('button', { name: /Alice Nováková/ }));
    await user.click(within(picker).getByRole('button', { name: t('owner.pick') }));
    const again = await screen.findByRole('alertdialog', { name: t('owner.confirm.title') });
    expect(within(again).queryByRole('checkbox')).toBeNull();
    expect(
      within(again).getByText(t('owner.confirm.text', { name: 'Stehenní kost', owner: 'Alice Nováková' })),
    ).toBeTruthy();
    const before = puts().length;
    await user.click(within(again).getByRole('button', { name: t('owner.confirm.button') }));
    await waitFor(() => expect(puts()).toHaveLength(before + 1));
    expect(JSON.parse(String(puts().at(-1)![1]?.body))).toEqual({ ownerId: 'alice-sub', version: 5 });
  });

  it('back to Dana after "Zpět": the box is shown again, unticked', async () => {
    const user = userEvent.setup();
    const confirm = await pickDana(user);
    await user.click(within(confirm).getByRole('checkbox', { name: t('owner.keep.label') }));
    await user.click(within(confirm).getByRole('button', { name: t('owner.confirm.back') }));
    const picker = await screen.findByRole('dialog', { name: t('owner.title', { name: 'Stehenní kost' }) });
    await user.click(await within(picker).findByRole('button', { name: /Dana Svobodová/ }));
    await user.click(within(picker).getByRole('button', { name: t('owner.pick') }));
    const again = await screen.findByRole('alertdialog', { name: t('owner.confirm.title') });
    expect((within(again).getByRole('checkbox', { name: t('owner.keep.label') }) as HTMLInputElement).checked).toBe(
      false,
    );
  });

  it('a 422 on /keepPreviousOwnerAs stays in the dialog with its reason (limit, not a teacher)', async () => {
    const user = userEvent.setup();
    keepRefused = 'COLLABORATOR_LIMIT_REACHED';
    try {
      const confirm = await pickDana(user);
      await user.click(within(confirm).getByRole('checkbox', { name: t('owner.keep.label') }));
      await user.click(within(confirm).getByRole('button', { name: t('owner.confirm.button') }));
      expect((await within(confirm).findByRole('alert')).textContent).toBe(t('owner.keep.limit'));
      keepRefused = 'COLLABORATOR_NOT_TEACHER';
      await user.click(within(confirm).getByRole('button', { name: t('owner.confirm.button') }));
      await waitFor(() => expect(within(confirm).getByRole('alert').textContent).toBe(t('owner.keep.notTeacher')));
    } finally {
      keepRefused = null;
    }
  });
});

describe('CRS-043: a chapter that is in a course', () => {
  afterEach(() => {
    courses = 0;
  });

  it('the confirmation says that students may lose it, but not when the previous owner keeps the right', async () => {
    courses = 1;
    const user = userEvent.setup();
    const confirm = await pickDana(user);
    expect(await within(confirm).findByText(t('owner.confirm.courses'))).toBeTruthy();
    await user.click(within(confirm).getByRole('checkbox', { name: t('owner.keep.label') }));
    expect(within(confirm).queryByText(t('owner.confirm.courses'))).toBeNull();
  });

  it('a chapter in no course has no such sentence', async () => {
    fetchSpy.mockClear();
    const confirm = await pickDana(userEvent.setup());
    await waitFor(() => expect(fetchSpy.mock.calls.some(([u]) => String(u).includes('/api/courses?'))).toBe(true));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(within(confirm).queryByText(t('owner.confirm.courses'))).toBeNull();
  });
});

describe('#415 the teacher search keeps within 100 characters', () => {
  it('a pasted text over 100 asks once for its whole words up to 100, silently; the box keeps it and teachers load', async () => {
    const user = userEvent.setup();
    // 89 + 1 + 14 = 104 characters; a hard cut at 100 would end inside the last word.
    const nineWords = Array.from({ length: 9 }, () => 'abcdefghi').join(' ');
    render(remote(i18n, '/chapters/c1'));
    await user.click(await screen.findByRole('button', { name: t('owner.button') }));
    const picker = await screen.findByRole('dialog', { name: t('owner.title', { name: 'Stehenní kost' }) });
    fetchSpy.mockClear();
    const box = within(picker).getByRole<HTMLInputElement>('searchbox');
    await user.click(box);
    await user.paste(`${nineWords} abcdefghijklmn`);
    const sentQ = () =>
      fetchSpy.mock.calls
        .map(([u]) => new URL(String(u), 'https://app'))
        .filter((u) => u.pathname === '/api/users')
        .map((u) => u.searchParams.get('q') ?? '');
    await waitFor(() => expect(sentQ()).toContain(nineWords));
    expect(sentQ().filter((q) => q === nineWords)).toHaveLength(1);
    expect(sentQ().every((q) => q.length <= 100)).toBe(true);
    expect(box.value).toBe(`${nineWords} abcdefghijklmn`);
    expect(await within(picker).findByRole('button', { name: /Dana Svobodová/ })).toBeTruthy();
    expect(screen.queryByText(i18n.t('common:searchNotice.shortened', { max: 100 }))).toBeNull();
  });
});

describe('the reader starts again from a new version of the chapter', () => {
  afterEach(() => {
    stored = undefined;
    down = false;
    held = undefined;
  });
  const versions = () => puts().map(([, init]) => (JSON.parse(String(init?.body)) as { version: number }).version);
  const button = () => screen.getByRole('button', { name: t('owner.button') });
  const reads = () =>
    fetchSpy.mock.calls.filter(([u, init]) => String(u).endsWith('/api/chapters/c1') && !init?.body).length;

  it('after the change the keyboard is on the button of the page read again', async () => {
    stored = chapter;
    const user = userEvent.setup();
    const confirm = await pickDana(user);
    const before = button();
    await user.click(within(confirm).getByRole('button', { name: t('owner.confirm.button') }));
    await waitFor(() => expect(before.isConnected).toBe(false));
    await waitFor(() => expect(document.activeElement).toBe(button()));
  });

  it('somebody else’s change is said in the dialog, and the next press goes on from the new version', async () => {
    stored = chapter;
    fetchSpy.mockClear();
    const user = userEvent.setup();
    const confirm = await pickDana(user);
    stored = { ...chapter, version: 7 };
    const press = () => user.click(within(confirm).getByRole('button', { name: t('owner.confirm.button') }));
    await press();
    expect((await within(confirm).findByRole('alert')).textContent).toBe(t('owner.conflict'));
    await press();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(versions()).toEqual([5, 7]);
  });

  it('closed after such a change, the page reads the chapter and the keyboard stays on the button', async () => {
    stored = chapter;
    const user = userEvent.setup();
    const confirm = await pickDana(user);
    stored = { ...chapter, version: 7 };
    await user.click(within(confirm).getByRole('button', { name: t('owner.confirm.button') }));
    await within(confirm).findByRole('alert');
    const before = button();
    const read = reads();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(reads()).toBeGreaterThan(read));
    await waitFor(() => expect(before.isConnected).toBe(false));
    await waitFor(() => expect(document.activeElement).toBe(button()));
  });
});

describe('the reader and its open dialogs', () => {
  afterEach(() => {
    stored = undefined;
    held = undefined;
    document.querySelector('[data-outside]')?.remove();
  });

  it('a field in use keeps the keyboard when the page starts again', async () => {
    stored = chapter;
    const user = userEvent.setup();
    const confirm = await pickDana(user);
    stored = { ...chapter, version: 7 };
    await user.click(within(confirm).getByRole('button', { name: t('owner.confirm.button') }));
    await within(confirm).findByRole('alert');
    let arrive!: () => void;
    held = new Promise<void>((resolve) => (arrive = resolve));
    const before = screen.getByRole('button', { name: t('owner.button') });
    await user.keyboard('{Escape}');
    const field = Object.assign(document.createElement('input'), { type: 'text' });
    field.dataset['outside'] = '';
    document.body.append(field);
    field.focus();
    arrive();
    await waitFor(() => expect(before.isConnected).toBe(false));
    // The new page shows the skeleton first: its button is there a moment later.
    await screen.findByRole('button', { name: t('owner.button') });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(document.activeElement).toBe(field);
  });

  /** A new version with another name arrives. */
  async function newVersion(client: QueryClient) {
    stored = { ...chapter, version: 6, name: 'Holenní kost' };
    await act(() => client.invalidateQueries());
  }
  const renamed = () => screen.findByRole('heading', { level: 1, name: 'Holenní kost' });

  it('a new version of a page with nothing open is shown, with nothing else changing on it', async () => {
    stored = chapter;
    const client = testQueryClient();
    render(remote(i18n, '/chapters/c1', client));
    await screen.findByRole('button', { name: t('owner.button') });
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    await newVersion(client);
    expect(await renamed()).toBeTruthy();
  });

  it.each([
    ['a bubble of the tour', { role: 'dialog' }],
    ['a toast', { role: 'alertdialog', 'aria-modal': 'false' }],
  ])('%s does not keep the old version on the page', async (_, attributes) => {
    stored = chapter;
    const client = testQueryClient();
    render(remote(i18n, '/chapters/c1', client));
    await screen.findByRole('button', { name: t('owner.button') });
    const other = document.body.appendChild(document.createElement('section'));
    for (const [name, value] of Object.entries(attributes)) other.setAttribute(name, value);
    try {
      await newVersion(client);
      expect(await renamed()).toBeTruthy();
    } finally {
      other.remove();
    }
  });

  it('a new version read while a dialog is open waits for the dialog to close', async () => {
    stored = chapter;
    const client = testQueryClient();
    const user = userEvent.setup();
    const confirm = await pickDana(user, client);
    stored = { ...chapter, version: 6, name: 'Holenní kost' };
    await act(() => client.invalidateQueries());
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(confirm.isConnected).toBe(true);
    await user.keyboard('{Escape}');
    expect(await screen.findByRole('heading', { level: 1, name: 'Holenní kost' })).toBeTruthy();
  });
});

describe('who has the button', () => {
  it('no one but the administrator: for any other viewer the component renders nothing and asks nothing', () => {
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient()}>
          <ChangeOwner chapter={chapter as Chapter} isAdmin={false} onChanged={() => undefined} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    expect(container.textContent).toBe('');
  });
});

describe('#724 a further page of teachers that fails', () => {
  it('the note says how many of how many are listed', async () => {
    morePagesFail = true;
    const user = userEvent.setup();
    render(remote(i18n, '/chapters/c1', testQueryClient()));
    await user.click(await screen.findByRole('button', { name: t('owner.button') }));
    const picker = await screen.findByRole('dialog', { name: t('owner.title', { name: 'Stehenní kost' }) });
    const note = i18n.t('common:partial.teachers', { shown: 2, total: 102 });
    expect(await within(picker).findByText(note, {}, { timeout: 20_000 })).toBeTruthy();
    morePagesFail = false;
  }, 40_000);
});

describe('the picker before a teacher can be chosen', () => {
  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    render(remote(i18n, '/chapters/c1'));
    await user.click(await screen.findByRole('button', { name: t('owner.button') }));
    return screen.findByRole('dialog', { name: t('owner.title', { name: 'Stehenní kost' }) });
  };

  it('while the teachers load it says that it is loading, not that none was found', async () => {
    let arrive!: () => void;
    heldTeachers = new Promise<void>((resolve) => (arrive = resolve));
    const picker = await open(userEvent.setup());
    expect(within(picker).getByRole('status').textContent).toBe(t('owner.loading'));
    expect(within(picker).queryByText(t('owner.empty.title'))).toBeNull();
    arrive();
    heldTeachers = undefined;
    await within(picker).findByRole('button', { name: /Dana Svobodová/ });
  });

  it('"Vybrat" waits for a choice with a name: the present owner who is not listed is none', async () => {
    listed = { ...teachers, elements: teachers.elements.slice(1), totalElements: 1 };
    const user = userEvent.setup();
    const picker = await open(user);
    const other = await within(picker).findByRole('button', { name: /Dana Svobodová/ });
    const pick = within(picker).getByRole('button', { name: t('owner.pick') }) as HTMLButtonElement;
    expect(pick.disabled).toBe(true);
    await user.click(other);
    expect(pick.disabled).toBe(false);
    listed = undefined;
  });

  it('offline, the load that cannot start is not said to be under way', async () => {
    onlineManager.setOnline(false);
    onTestFinished(() => onlineManager.setOnline(true));
    render(remote(i18n, '/chapters/c1'));
    const user = userEvent.setup();
    onlineManager.setOnline(true);
    await screen.findByRole('button', { name: t('owner.button') });
    onlineManager.setOnline(false);
    await user.click(screen.getByRole('button', { name: t('owner.button') }));
    const picker = await screen.findByRole('dialog', { name: t('owner.title', { name: 'Stehenní kost' }) });
    await within(picker).findByText(i18n.t('common:noConnection'));
    expect(within(picker).queryByText(t('owner.loading'))).toBeNull();
    expect(within(picker).getByRole('status').textContent).toBe(
      `${t('owner.error')}. ${i18n.t('common:noConnection')}`,
    );
  });

  it('a list that cannot be loaded is said as that, not as no teachers', async () => {
    usersRefused = true;
    onTestFinished(() => void (usersRefused = false));
    const picker = await open(userEvent.setup());
    await within(picker).findByRole('heading', { name: t('owner.error') });
    expect(within(picker).getByText(i18n.t('errors:NOT_PERMITTED'))).toBeTruthy();
    expect(within(picker).getByRole('status').textContent).toBe(
      `${t('owner.error')}. ${i18n.t('errors:NOT_PERMITTED')}`,
    );
  });

  it('a list that stays after a failed reread keeps its count', async () => {
    onTestFinished(() => void (usersRefused = false));
    const client = testQueryClient();
    const user = userEvent.setup();
    render(remote(i18n, '/chapters/c1', client));
    await user.click(await screen.findByRole('button', { name: t('owner.button') }));
    const picker = await screen.findByRole('dialog', { name: t('owner.title', { name: 'Stehenní kost' }) });
    await within(picker).findByRole('button', { name: /Dana Svobodová/ });
    usersRefused = true;
    await act(() => client.refetchQueries());
    expect(within(picker).getByRole('status').textContent).toBe(t('owner.count', { count: 2 }));
  });
});
