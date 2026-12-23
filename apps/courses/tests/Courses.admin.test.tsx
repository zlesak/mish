// @vitest-environment jsdom
// #389, CRS-035 (ADR 0010 R100) as the admin carol: a grant an admin makes reaches every chapter of the course, so the
// editor and the course page tell her so, and no chapter is marked "Mimo zpřístupnění kurzu"; the picker offers every
// chapter (listChapters?shareable=true answers all of them to an admin). The teacher's texts: Courses.test.tsx.
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from './auth';
import { loadI18n, remote } from './render';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const notFound = () => json({ type: 'about:blank', title: 'Not found', status: 404, code: 'NOT_FOUND' }, 404);

const chapter = (chapterId: string, name: string, grantingOwnerIds = ['alice-sub']) => ({
  chapterId,
  name,
  state: 'published',
  accessible: true,
  grantingOwnerIds,
});
// alice's course with dana's chapter c2 in it.
const course = {
  id: 'K',
  name: 'Mozek',
  description: null,
  state: 'published',
  version: 4,
  ownerIds: ['alice-sub'],
  creatorId: 'alice-sub',
  creatorName: 'Alice Učitelová',
  chapterIds: ['c1', 'c2'],
  chapters: [chapter('c1', 'Mozeček'), chapter('c2', 'Mozkový kmen', [])],
};
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  switch (url.pathname) {
    case '/api/courses/K':
      return json(course);
    case '/api/courses/K/access-grants':
      return json([]);
    case '/api/chapters':
      return json({
        total: 1,
        page: 0,
        elements: [{ id: 'c9', name: 'Hypotalamus', state: 'published', ownerId: 'dana-sub' }],
      });
    case '/api/groups':
      return json({ total: 0, page: 0, elements: [] });
    case '/api/groups/g1':
      return json({
        id: 'g1',
        name: 'Seminář dany',
        description: null,
        version: 1,
        source: 'manual',
        ownerId: 'dana-sub',
        memberCount: 0,
        members: [],
        joinCode: null,
      });
    case '/api/chapters/reading-progress':
      return json({ total: 0, page: 0, elements: [] });
    default:
      return notFound();
  }
});

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`courses:${key}`, values);

beforeAll(async () => {
  await fakeAuth(tokensFor('carol-sub', ['student', 'admin'], 'carol')).restore();
  i18n = await loadI18n();
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/select-dialog'), import('@mish/ui/select')]);
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
});

describe('#381 the editor’s guard admits an admin (no teacher role, D2)', () => {
  it('the admin reaches the editor past the teacher guard', async () => {
    render(remote(i18n, '/courses/K/edit'));
    await screen.findByRole('list', { name: t('editor.chapters.list') });
    expect(document.querySelector('[data-require-role="admin"]')).not.toBeNull();
  });

  it('a new course stays behind the teacher guard: the admin meets it', async () => {
    render(remote(i18n, '/courses/new'));
    const name = await screen.findByLabelText(new RegExp(t('editor.name')));
    expect(name.closest('[data-require-role="teacher"]')).not.toBeNull();
  });
});

// #457 (Q14 B): the group pages are in this remote now; an admin reads every group, past the same guard.
describe('#457 the group pages admit an admin (no teacher role, D2)', () => {
  it('the admin reaches the groups listing past the teacher guard', async () => {
    render(remote(i18n, '/courses/groups'));
    await screen.findByRole('heading', { level: 1, name: i18n.t('groups:list.title') });
    expect(await screen.findByText(i18n.t('groups:list.empty.title'))).toBeTruthy();
    expect(document.querySelector('[data-require-role="admin"]')).not.toBeNull();
  });

  it('the admin reaches another teacher’s group past the teacher guard', async () => {
    render(remote(i18n, '/courses/groups/g1'));
    await screen.findByRole('heading', { level: 1, name: 'Seminář dany' });
    expect(document.querySelector('[data-require-role="admin"]')).not.toBeNull();
  });
});

describe('#389 CRS-035 for an admin: her grant reaches every chapter of the course', () => {
  it('the editor says so in "Kapitoly kurzu" and "Zpřístupnění kurzu"; another teacher’s chapter is not marked', async () => {
    render(remote(i18n, '/courses/K/edit'));
    const list = await screen.findByRole('list', { name: t('editor.chapters.list') });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).queryByText(t('foreign.outside'))).toBeNull();
    expect(screen.getByText(t('foreign.helpAdmin'))).toBeTruthy();
    expect(screen.queryByText(t('foreign.help'))).toBeNull();
    expect(screen.getByText(t('access.introAdmin'))).toBeTruthy();
    expect(screen.queryByText(t('access.intro'))).toBeNull();
  });

  it('the chapter picker does not mark another teacher’s chapter either', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/K/edit'));
    await user.click(await screen.findByRole('button', { name: t('editor.chapters.add') }));
    const dialog = await screen.findByRole('dialog', { name: t('picker.title') });
    const option = await within(dialog).findByRole('button', { name: /Hypotalamus/ });
    expect(option.textContent).not.toContain(t('foreign.outside'));
    expect(option.textContent).not.toContain(t('picker.shared'));
  });

  it('the course page: no "Mimo zpřístupnění kurzu", the admin’s help', async () => {
    render(remote(i18n, '/courses/K'));
    const list = await screen.findByRole('list', { name: t('page.chapters') });
    expect(within(list).getAllByRole('link')).toHaveLength(2);
    expect(within(list).queryByText(t('foreign.outside'))).toBeNull();
    expect(screen.getByText(t('foreign.helpAdmin'))).toBeTruthy();
    expect(screen.queryByText(t('foreign.help'))).toBeNull();
    const asked = fetchSpy.mock.calls.map(([u]) => new URL(String(u), 'https://app').pathname);
    expect(asked).not.toContain('/api/courses/K/access-grants');
  });
});
