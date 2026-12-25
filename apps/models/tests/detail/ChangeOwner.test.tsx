// @vitest-environment jsdom
// "Změnit vlastníka" of a model (#113, M2-13): only the administrator has it; the picker lists known teachers
// (listUsers), confirming sends ownerId + version, a refused owner shows the reason, the previous owner is not offered
// as a reason to keep editing (the API decides; the UI only asks).
import { cleanup, configure, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { onlineManager, QueryClient } from '@tanstack/react-query';
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';
import { fakeApi, json } from '../fakeApi';

vi.mock('@mish/3d-viewer', () => ({ ModelViewer: () => null, fromModelDetail: () => null }));

const model = {
  id: 'm1',
  name: 'Koule',
  state: 'published',
  processingState: 'ready',
  ownerId: 'alice-sub',
  version: 3,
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
let usersAnswer: (url: URL) => unknown = () => teachers;
const answer = (body: unknown) => (body instanceof Response || body instanceof Promise ? body : json(body));
let ownerAnswer: () => Response = () => json({ ...model, ownerId: 'dana-sub', version: 4 });
const { api, calls } = fakeApi({
  'GET /api/models/m1': () => json(model),
  'GET /api/models/m1/usage': () => json({ chapters: [], quizzes: [], hiddenQuizzes: 0 }),
  // users.yaml `q` maxLength 100 (apps/api queryText(100)): a longer one is refused.
  'GET /api/users': (url) =>
    (url.searchParams.get('q') ?? '').length > 100
      ? json({ type: '/problems/request-invalid', title: 'x', status: 400, code: 'REQUEST_INVALID' }, 400)
      : answer(usersAnswer(url)),
  'PUT /api/models/m1/owner': () => ownerAnswer(),
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('carol-sub', ['student', 'admin'], 'carol')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', api);
});
afterEach(() => cleanup());
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`models:${key}`, values);

async function pickDana(user: ReturnType<typeof userEvent.setup>) {
  render(remote(i18n, '/models/m1'));
  await user.click(await screen.findByRole('button', { name: t('owner.button') }));
  const picker = await screen.findByRole('dialog', { name: t('owner.title', { name: 'Koule' }) });
  await user.click(await within(picker).findByRole('button', { name: /Dana Svobodová/ }));
  await user.click(within(picker).getByRole('button', { name: t('owner.pick') }));
}

// The first render and the first open dialogs (React Aria, jsdom) are cold code: hundreds of ms on a fast machine,
// seconds on a 2-core CI runner. Done once here (own hook timeout 60 s), so the first test's timeout measures the page.
beforeAll(async () => {
  // Waits here may take seconds on a cold CI runner; the warm-up asserts nothing about speed.
  const previous = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: 30_000 });
  try {
    await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/select-dialog')]);
    await pickDana(userEvent.setup());
    await screen.findByRole('alertdialog', { name: t('owner.confirm.title') });
    cleanup();
    api.mockClear();
  } finally {
    configure({ asyncUtilTimeout: previous });
  }
}, 60_000);

describe('model: change owner (admin)', () => {
  it('asks for teachers only, confirms, and sends the new ownerId with the current version', async () => {
    const user = userEvent.setup();
    await pickDana(user);
    const confirm = await screen.findByRole('alertdialog', { name: t('owner.confirm.title') });
    expect(within(confirm).getByText(t('owner.confirm.text', { name: 'Koule', owner: 'Dana Svobodová' }))).toBeTruthy();
    const usersCall = api.mock.calls.map(([u]) => String(u)).find((u) => u.includes('/api/users'));
    expect(usersCall).toContain('role=teacher');
    expect(calls('PUT', '/api/models/m1/owner')).toBe(0);
    await user.click(within(confirm).getByRole('button', { name: t('owner.confirm.button') }));
    await waitFor(() => expect(calls('PUT', '/api/models/m1/owner')).toBe(1));
    const put = api.mock.calls.find(([, init]) => init?.method === 'PUT')!;
    expect(JSON.parse(String(put[1]?.body))).toEqual({ ownerId: 'dana-sub', version: 3 });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('a 422 OWNER_NOT_TEACHER keeps the dialog open with the reason, nothing is closed silently', async () => {
    ownerAnswer = () =>
      json(
        {
          type: '/problems/validation',
          title: 'x',
          status: 422,
          code: 'VALIDATION_FAILED',
          errors: [{ pointer: '/ownerId', code: 'OWNER_NOT_TEACHER' }],
        },
        422,
      );
    const user = userEvent.setup();
    await pickDana(user);
    const confirm = await screen.findByRole('alertdialog', { name: t('owner.confirm.title') });
    await user.click(within(confirm).getByRole('button', { name: t('owner.confirm.button') }));
    expect((await within(confirm).findByRole('alert')).textContent).toBe(t('owner.notTeacher'));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    ownerAnswer = () => json({ ...model, ownerId: 'dana-sub', version: 4 });
  });

  it('Back returns to the picker; cancelling the picker sends nothing', async () => {
    const user = userEvent.setup();
    await pickDana(user);
    const confirm = await screen.findByRole('alertdialog', { name: t('owner.confirm.title') });
    await user.click(within(confirm).getByRole('button', { name: t('owner.confirm.back') }));
    const picker = await screen.findByRole('dialog', { name: t('owner.title', { name: 'Koule' }) });
    await user.click(within(picker).getByRole('button', { name: t('common.cancel') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('PUT', '/api/models/m1/owner')).toBe(0);
  });
});

describe('#415 the teacher search keeps within 100 characters', () => {
  it('a pasted text over 100 asks once for its whole words up to 100, silently; the box keeps it and teachers load', async () => {
    const user = userEvent.setup();
    // 89 + 1 + 14 = 104 characters; a hard cut at 100 would end inside the last word.
    const nineWords = Array.from({ length: 9 }, () => 'abcdefghi').join(' ');
    render(remote(i18n, '/models/m1'));
    await user.click(await screen.findByRole('button', { name: t('owner.button') }));
    const picker = await screen.findByRole('dialog', { name: t('owner.title', { name: 'Koule' }) });
    api.mockClear();
    const box = within(picker).getByRole<HTMLInputElement>('searchbox');
    await user.click(box);
    await user.paste(`${nineWords} abcdefghijklmn`);
    const sentQ = () =>
      api.mock.calls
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

describe('#724 more teachers than one page', () => {
  const teacher = (id: string, name: string) => ({ id, name, roles: ['teacher'] });
  afterEach(() => {
    usersAnswer = () => teachers;
  });

  it('the present owner far down the list is there, and a name chosen before another search stays', async () => {
    usersAnswer = (url) => {
      if (url.searchParams.get('q')) return { total: 1, page: 0, elements: [teacher('z', 'Zora Malá')] };
      const page = Number(url.searchParams.get('page'));
      const elements =
        page === 0
          ? Array.from({ length: 100 }, (_, i) => teacher(`t${i}`, `Učitel ${i}`))
          : [teacher('alice-sub', 'Alice Nováková'), teacher('dana-sub', 'Dana Svobodová')];
      return { total: 102, page, elements };
    };
    const user = userEvent.setup();
    render(remote(i18n, '/models/m1'));
    await user.click(await screen.findByRole('button', { name: t('owner.button') }));
    const picker = await screen.findByRole('dialog', { name: t('owner.title', { name: 'Koule' }) });
    const owner = await within(picker).findByRole('button', { name: /Alice Nováková/ }, { timeout: 10_000 });
    expect(owner.getAttribute('aria-pressed')).toBe('true');
    await user.click(within(picker).getByRole('button', { name: /Dana Svobodová/ }));
    await user.type(within(picker).getByRole('searchbox'), 'zora');
    await within(picker).findByRole('button', { name: /Zora Malá/ });
    await user.click(within(picker).getByRole('button', { name: t('owner.pick') }));
    const confirm = await screen.findByRole('alertdialog', { name: t('owner.confirm.title') });
    expect(within(confirm).getByText(t('owner.confirm.text', { name: 'Koule', owner: 'Dana Svobodová' }))).toBeTruthy();
  }, 30_000);

  it('a further page that fails: the note says how many are there; the owner from it cannot be confirmed by id', async () => {
    usersAnswer = (url) => {
      if (url.searchParams.get('page') !== null)
        return json({ type: 'about:blank', title: 'x', status: 503, code: 'SERVICE_UNAVAILABLE' }, 503);
      return { total: 102, page: 0, elements: Array.from({ length: 100 }, (_, i) => teacher(`t${i}`, `Učitel ${i}`)) };
    };
    const user = userEvent.setup();
    render(remote(i18n, '/models/m1'));
    await user.click(await screen.findByRole('button', { name: t('owner.button') }));
    const picker = await screen.findByRole('dialog', { name: t('owner.title', { name: 'Koule' }) });
    const note = i18n.t('common:partial.teachers', { shown: 100, total: 102 });
    expect(await within(picker).findByText(note, {}, { timeout: 20_000 })).toBeTruthy();
    // The present owner is chosen for the dialog, but their name did not come: nothing to confirm.
    expect(within(picker).getByRole<HTMLButtonElement>('button', { name: t('owner.pick') }).disabled).toBe(true);
  }, 40_000);
});

describe('#789 the picker before a teacher can be chosen', () => {
  afterEach(() => {
    usersAnswer = () => teachers;
  });
  const open = async (user: ReturnType<typeof userEvent.setup>, client?: QueryClient) => {
    render(remote(i18n, '/models/m1', client));
    await user.click(await screen.findByRole('button', { name: t('owner.button') }));
    return screen.findByRole('dialog', { name: t('owner.title', { name: 'Koule' }) });
  };

  it('while the teachers load it says that it is loading, not that none was found', async () => {
    let arrive!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => (arrive = resolve));
    usersAnswer = () => held;
    const picker = await open(userEvent.setup());
    expect(within(picker).getByRole('status').textContent).toBe(t('owner.loading'));
    expect(within(picker).queryByText(t('owner.empty.title'))).toBeNull();
    arrive(json(teachers));
    await within(picker).findByRole('button', { name: /Dana Svobodová/ });
  });

  it('"Vybrat" waits for a choice with a name: the present owner who is not listed is none', async () => {
    usersAnswer = () => ({ ...teachers, elements: teachers.elements.slice(1), totalElements: 1 });
    const user = userEvent.setup();
    const picker = await open(user);
    const other = await within(picker).findByRole('button', { name: /Dana Svobodová/ });
    const pick = within(picker).getByRole<HTMLButtonElement>('button', { name: t('owner.pick') });
    expect(pick.disabled).toBe(true);
    await user.click(other);
    expect(pick.disabled).toBe(false);
  });

  it('offline, the load that cannot start is not said to be under way', async () => {
    onTestFinished(() => onlineManager.setOnline(true));
    render(remote(i18n, '/models/m1'));
    const user = userEvent.setup();
    const button = await screen.findByRole('button', { name: t('owner.button') });
    onlineManager.setOnline(false);
    await user.click(button);
    const picker = await screen.findByRole('dialog', { name: t('owner.title', { name: 'Koule' }) });
    await within(picker).findByText(i18n.t('common:noConnection'));
    expect(within(picker).getByText(t('owner.error'))).toBeTruthy();
    expect(within(picker).queryByText(t('owner.loading'))).toBeNull();
    expect(within(picker).queryByText(t('owner.empty.title'))).toBeNull();
    expect(within(picker).getByRole('status').textContent).toBe(
      `${t('owner.error')}. ${i18n.t('common:noConnection')}`,
    );
  });

  it('a list that cannot be loaded is said as that, not as no teachers', async () => {
    usersAnswer = () => json({ type: 'about:blank', title: 'x', status: 403, code: 'NOT_PERMITTED' }, 403);
    const picker = await open(userEvent.setup(), new QueryClient({ defaultOptions: { queries: { retry: false } } }));
    await within(picker).findByRole('heading', { name: t('owner.error') });
    expect(within(picker).getByText(i18n.t('errors:NOT_PERMITTED'))).toBeTruthy();
    expect(within(picker).getByRole('status').textContent).toBe(
      `${t('owner.error')}. ${i18n.t('errors:NOT_PERMITTED')}`,
    );
  });
});
