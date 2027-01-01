// @vitest-environment jsdom
// The course editor apart in content and people (#1062): what students see of each chapter, what is said before a
// removal, whose a group is, leaving a course, and a draft course that is granted.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { onlineManager } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatDate, type I18n } from '@mish/i18n';
import { showToast } from '@mish/ui/toast';
import { gives, seenBy } from '../src/order';
import { fakeAuth, tokensFor } from './auth';
import { currentLocation, loadI18n, remote } from './render';

vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const chapter = (chapterId: string, name: string, over: Record<string, unknown> = {}) => ({
  chapterId,
  name,
  state: 'published',
  accessible: true,
  grantingOwnerIds: ['alice-sub'],
  ...over,
});
const grant = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  courseId: 'K',
  target: { type: 'group', groupId: 'g-own' },
  unreachedChapterIds: ['c2'],
  creatorId: 'alice-sub',
  creatorName: 'Alice',
  groupName: 'Kruh 3',
  ...over,
});
const baseCourse = () => ({
  id: 'K',
  name: 'Mozek',
  description: null,
  state: 'published',
  version: 4,
  ownerIds: ['alice-sub', 'dana-sub'],
  owners: [
    { id: 'alice-sub', name: 'Alice' },
    { id: 'dana-sub', name: 'Dana' },
  ],
  chapterIds: ['c1', 'c2', 'c3'],
  chapters: [chapter('c1', 'Mozeček'), chapter('c2', 'Kmen'), chapter('c3', 'Kůra', { state: 'draft' })],
});

let course: ReturnType<typeof baseCourse>;
let grants: ReturnType<typeof grant>[] | 'fail';
let groups: Record<string, unknown>[];
const puts: Record<string, unknown>[] = [];
/** How the next write of the course ends: answered, refused by a newer version, or stored without an answer. */
let put: 'ok' | 'conflict' | 'lost';
/** What a write of the course makes of the grants, and what holds their next read. */
let grantsAfterPut: ReturnType<typeof grant>[] | undefined;
let grantsGate: Promise<void> | undefined;
let putGate: Promise<void> | undefined;
/** What getCourseImpact answers; 'fail' = it cannot be read. */
let impact: Record<string, unknown> | 'fail';
const asked: string[] = [];
const fetchStub = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const key = `${init?.method ?? 'GET'} ${url.pathname}`;
  switch (key) {
    case 'GET /api/courses/K':
      return json(course);
    case 'PUT /api/courses/K': {
      const body = JSON.parse(String(init!.body)) as { ownerIds?: string[]; chapterIds?: string[] };
      puts.push(body);
      await putGate;
      if (grantsAfterPut) grants = grantsAfterPut;
      if (body.chapterIds)
        course = {
          ...course,
          chapterIds: body.chapterIds,
          chapters: body.chapterIds.map((id) => course.chapters.find((c) => c.chapterId === id) ?? chapter(id, 'Nová')),
        };
      if (put === 'conflict') return json({ status: 409, code: 'VERSION_CONFLICT' }, 409);
      course = { ...course, ownerIds: body.ownerIds ?? course.ownerIds, version: course.version + 1 };
      if (put === 'lost') throw new TypeError('Failed to fetch');
      return json(course);
    }
    case 'GET /api/courses/K/impact':
      asked.push(url.search);
      return impact === 'fail' ? json({ status: 503, code: 'SERVICE_UNAVAILABLE' }, 503) : json(impact);
    case 'GET /api/courses':
      return json({ total: 0, page: 0, elements: [] });
    case 'GET /api/courses/K/access-grants':
      await grantsGate;
      return grants === 'fail' ? json({ status: 503, code: 'SERVICE_UNAVAILABLE' }, 503) : json(grants);
    case 'GET /api/groups':
      return json({ total: groups.length, page: 0, elements: groups });
    case 'GET /api/chapters':
      return json({
        total: 1,
        page: 0,
        elements: [{ id: 'c9', name: 'Nová', state: 'published', ownerId: 'alice-sub', myRight: 'owner' }],
      });
    default:
      return json({ status: 404, code: 'NOT_FOUND' }, 404);
  }
};

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`courses:${key}`, values);

beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'Alice')).restore();
  i18n = await loadI18n();
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/select-dialog')]);
  vi.stubGlobal('fetch', fetchStub);
}, 60_000);
beforeEach(() => {
  course = baseCourse();
  grants = [grant('a')];
  groups = [{ id: 'g-own', name: 'Kruh 3', memberCount: 12 }];
  puts.length = 0;
  asked.length = 0;
  impact = { students: 2, everyone: false, from: null, chapters: [{ chapterId: 'c1', students: 2, everyone: false }] };
  put = 'ok';
  grantsAfterPut = undefined;
  grantsGate = undefined;
  putGate = undefined;
});
afterEach(() => {
  cleanup();
  vi.mocked(showToast).mockClear();
});

const open = async () => {
  const user = userEvent.setup();
  render(remote(i18n, '/courses/K/edit'));
  await screen.findByRole('list', { name: t('editor.chapters.list') });
  return user;
};
const rows = () => within(screen.getByRole('list', { name: t('editor.chapters.list') })).getAllByRole('listitem');
const removeChapter = (name: string) => screen.getByRole('button', { name: t('editor.chapters.remove', { name }) });
const groupLabel = () =>
  t('access.target.members', { target: t('access.target.group', { name: 'Kruh 3' }), count: 12 });

describe('whether students see a chapter', () => {
  const c = { chapterId: 'c1', state: 'published' as const };
  const base = { grants: [], saved: ['c1'], published: true, now: Date.parse('2027-03-01T12:00:00Z') };
  const holding = { unreachedChapterIds: [] };

  it.each([
    ['a draft chapter', { ...c, state: 'draft' as const }, { grants: [holding] }, 'draft'],
    ['a grant that holds', c, { grants: [holding] }, 'yes'],
    ['in a draft course', c, { grants: [holding], published: false }, 'courseDraft'],
    ['no grant', c, { grants: [] }, 'no'],
    ['a grant that misses it', c, { grants: [{ unreachedChapterIds: ['c1'] }] }, 'no'],
    ['a grant that is over', c, { grants: [{ validTo: '2027-02-01T00:00:00Z' }] }, 'no'],
    ['a grant still to come', c, { grants: [{ validFrom: '2027-04-01T00:00:00Z' }] }, 'no'],
    ['no grant of the course, but another access', { ...c, otherAccess: true }, { grants: [] }, 'other'],
    [
      'a draft course, but another access',
      { ...c, otherAccess: true },
      { grants: [holding], published: false },
      'other',
    ],
    ['both', { ...c, otherAccess: true }, { grants: [holding] }, 'yes'],
    ['a draft chapter with an access', { ...c, state: 'draft' as const, otherAccess: true }, { grants: [] }, 'draft'],
    ['grants not read', c, { grants: undefined }, null],
    ['a chapter not saved yet', c, { grants: [holding], saved: [] }, null],
  ])('%s', (_, chapterOf, over, expected) => {
    expect(seenBy(chapterOf, { ...base, ...over })).toBe(expected);
  });

  it('each chapter of the editor says it', async () => {
    await open();
    await waitFor(() => expect(rows()[0]!.textContent).toContain(t('editor.chapters.seen.yes')));
    expect(rows()[1]!.textContent).toContain(t('editor.chapters.seen.no'));
    expect(rows()[2]!.textContent).toContain(t('editor.chapters.seen.draft'));
  });
});

describe('how many students lose access, before a removal (CRS-048)', () => {
  const dialogOf = async (user: ReturnType<typeof userEvent.setup>, opener: HTMLElement) => {
    await user.click(opener);
    return screen.findByRole('alertdialog');
  };
  const ready = async () => {
    const user = await open();
    await waitFor(() => expect(rows()[0]!.textContent).toContain(t('editor.chapters.seen.yes')));
    return user;
  };

  it('a chapter that another access keeps open is said so', async () => {
    course = {
      ...baseCourse(),
      chapters: [chapter('c1', 'Mozeček', { otherAccess: true }), chapter('c2', 'Kmen', { otherAccess: true })],
    };
    await open();
    await waitFor(() => expect(rows()[1]!.textContent).toContain(t('editor.chapters.seen.other')));
  });

  it('a chapter: the number of that chapter', async () => {
    const user = await ready();
    const dialog = await dialogOf(user, removeChapter('Mozeček'));
    await waitFor(() => expect(dialog.textContent).toContain(t('editor.impact.students', { count: 2 })));
    expect(asked).toEqual(['?chapterId=c1']);
  });

  it('an access that only starts later is said with its day, in one lasting status', async () => {
    impact = { students: 2, everyone: false, from: '2027-04-01T00:00:00Z', chapters: [] };
    const user = await ready();
    const dialog = await dialogOf(user, removeChapter('Mozeček'));
    const status = within(dialog).getByRole('status');
    await waitFor(() =>
      expect(status.textContent).toContain(
        t('editor.impact.from', {
          date: formatDate('2027-04-01T00:00:00Z', {
            locale: i18n.resolvedLanguage!,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          }),
        }),
      ),
    );
    expect(status.textContent).toContain(t('editor.impact.students', { count: 2 }));
  });

  it('nobody loses it', async () => {
    impact = { students: 0, everyone: false, from: null, chapters: [] };
    const user = await ready();
    const dialog = await dialogOf(user, removeChapter('Mozeček'));
    await waitFor(() => expect(dialog.textContent).toContain(t('editor.impact.none')));
  });

  it('the course: the students altogether and by chapter, "all signed-in" without a number', async () => {
    impact = {
      students: 5,
      everyone: true,
      chapters: [
        { chapterId: 'c1', students: 5, everyone: false },
        { chapterId: 'c2', students: 0, everyone: true },
      ],
    };
    const user = await ready();
    const dialog = await dialogOf(user, screen.getByRole('button', { name: t('editor.delete.button') }));
    await waitFor(() => expect(dialog.textContent).toContain(t('editor.impact.everyone')));
    expect(dialog.textContent).toContain(t('editor.impact.chapter', { name: 'Mozeček', count: 5 }));
    expect(dialog.textContent).toContain(t('editor.impact.chapterEveryone', { name: 'Kmen' }));
  });

  it('a number that cannot be read is said unknown and does not hold the removal', async () => {
    impact = 'fail';
    const user = await ready();
    const dialog = await dialogOf(user, removeChapter('Mozeček'));
    await waitFor(() => expect(dialog.textContent).toContain(t('editor.impact.unknown')));
    await user.click(within(dialog).getByRole('button', { name: t('editor.chapters.removeDialog.confirm') }));
    await waitFor(() => expect(rows()).toHaveLength(2));
  });
});

describe('before a removal it is said who loses what', () => {
  it('a chapter: asks, names the course’s targets; kept on "Ponechat", removed with the keyboard on the next', async () => {
    const user = await open();
    await waitFor(() => expect(rows()[0]!.textContent).toContain(t('editor.chapters.seen.yes')));
    await user.click(removeChapter('Mozeček'));
    const dialog = await screen.findByRole('alertdialog', {
      name: t('editor.chapters.removeDialog.title', { name: 'Mozeček' }),
    });
    expect(dialog.textContent).toContain(t('editor.chapters.removeDialog.access'));
    expect(dialog.textContent).toContain(t('editor.chapters.removeDialog.targets', { targets: groupLabel() }));
    expect(dialog.textContent).toContain(t('editor.chapters.removeDialog.later'));
    await user.click(within(dialog).getByRole('button', { name: t('editor.chapters.removeDialog.keep') }));
    expect(rows()).toHaveLength(3);
    await user.click(removeChapter('Mozeček'));
    await user.click(await screen.findByRole('button', { name: t('editor.chapters.removeDialog.confirm') }));
    await waitFor(() => expect(rows()).toHaveLength(2));
    await waitFor(() => expect(document.activeElement).toBe(removeChapter('Kmen')));
    expect(screen.getByText(t('editor.dirty'))).toBeTruthy();
  });

  it('a chapter of a draft course that nothing grants goes at once', async () => {
    course = { ...baseCourse(), state: 'draft' };
    grants = [];
    const user = await open();
    await screen.findByText(new RegExp(t('access.empty.title')));
    await user.click(removeChapter('Mozeček'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(rows()).toHaveLength(2);
  });

  const deleteDialog = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: t('editor.delete.button') }));
    return screen.findByRole('alertdialog', { name: t('editor.delete.title', { name: 'Mozek' }) });
  };

  it('the course: names the chapters and the targets and that it is for good', async () => {
    const user = await open();
    await waitFor(() => expect(rows()[0]!.textContent).toContain(t('editor.chapters.seen.yes')));
    const dialog = await deleteDialog(user);
    expect(dialog.textContent).toContain(t('editor.delete.goes.grants', { targets: groupLabel() }));
    expect(dialog.textContent).toContain(t('editor.delete.goes.access', { names: '„Mozeček“' }));
    expect(dialog.textContent).toContain(t('editor.delete.forGood'));
  });

  it('the course with grants not read: said without naming or counting anything', async () => {
    grants = 'fail';
    const user = await open();
    await screen.findByText(t('access.error'));
    const dialog = await deleteDialog(user);
    expect(dialog.textContent).toContain(t('editor.delete.goes.accessUnknown'));
  });

  const owners = () => screen.getByRole('list', { name: t('owners.list') });
  const removeOwner = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    await user.click(within(owners()).getByRole('button', { name: t('owners.remove', { name }) }));
    return screen.findByRole('alertdialog');
  };

  it('a co-owner: nothing of the students’ is lost, and it is stored at once', async () => {
    const user = await open();
    const dialog = await removeOwner(user, 'Dana');
    expect(dialog.textContent).toContain(t('owners.confirm.other', { name: 'Dana' }));
    expect(dialog.textContent).toContain(t('owners.confirm.keeps'));
    await user.click(within(dialog).getByRole('button', { name: t('owners.confirm.remove') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(puts).toHaveLength(1);
    expect(showToast).toHaveBeenCalledWith({ tone: 'success', title: t('owners.removed') });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: t('owners.add') })));
  });

  it('a co-owner of a course changed meanwhile: the conflict is said, nothing is claimed removed', async () => {
    put = 'conflict';
    const user = await open();
    const dialog = await removeOwner(user, 'Dana');
    await user.click(within(dialog).getByRole('button', { name: t('owners.confirm.remove') }));
    expect(await screen.findByRole('alertdialog', { name: t('editor.conflict.title') })).toBeTruthy();
    expect(screen.queryByRole('alertdialog', { name: t('owners.confirm.title') })).toBeNull();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('a removal stored without an answer is found stored', async () => {
    put = 'lost';
    const user = await open();
    const dialog = await removeOwner(user, 'Dana');
    await user.click(within(dialog).getByRole('button', { name: t('owners.confirm.remove') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(within(owners()).getAllByRole('listitem')).toHaveLength(1);
    expect(showToast).toHaveBeenCalledWith({ tone: 'success', title: t('owners.removed') });
  });

  it('oneself: warns, also of the unsaved changes, and leaves for the listing with a message', async () => {
    const user = await open();
    await waitFor(() => expect(rows()[0]!.textContent).toContain(t('editor.chapters.seen.yes')));
    await user.type(screen.getByLabelText(new RegExp(t('editor.name'))), ' 2');
    const dialog = await removeOwner(user, 'Alice');
    expect(dialog.textContent).toContain(t('owners.confirm.self'));
    expect(dialog.textContent).toContain(t('owners.confirm.ownGrants'));
    expect(dialog.textContent).toContain(t('owners.confirm.unsaved'));
    await user.click(within(dialog).getByRole('button', { name: t('owners.confirm.leave') }));
    await waitFor(() => expect(currentLocation()).toBe('/courses'));
    expect(showToast).toHaveBeenCalledWith({
      tone: 'info',
      title: t('owners.left'),
      description: t('owners.leftText', { name: 'Mozek' }),
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('the access of a course', () => {
  it('of a draft says that students see the course only after publishing', async () => {
    course = { ...baseCourse(), state: 'draft' };
    await open();
    expect(await screen.findByText(t('access.draft'))).toBeTruthy();
  });

  it('of a published one does not', async () => {
    await open();
    expect(screen.queryByText(t('access.draft'))).toBeNull();
  });

  it('names another teacher’s group with its owner, and says before its removal whose it is', async () => {
    const named = { groupName: 'Kruh 7', groupOwnerName: 'Dana Nováková' };
    grants = [grant('a', { creatorId: 'dana-sub', creatorName: 'Dana', ...named })];
    groups = [];
    const user = await open();
    const target = t('access.target.groupOwned', { name: 'Kruh 7', owner: 'Dana Nováková' });
    const label = t('access.giver.ofNamed', { target, name: 'Dana' });
    await user.click(await screen.findByRole('button', { name: t('access.remove.label', { target: label }) }));
    const dialog = await screen.findByRole('alertdialog', { name: t('access.remove.title') });
    expect(dialog.textContent).toContain(t('access.remove.foreignGroup', { owner: 'Dana Nováková' }));
    expect(dialog.textContent).toContain(t('access.remove.chapters', { names: 'Mozeček' }));
  });

  it('names the owner of a group where the grant carries it', async () => {
    grants = [grant('a', { groupName: 'Kruh 3', groupOwnerName: 'Eva' })];
    await open();
    expect(await screen.findByText(t('access.target.groupOwned', { name: 'Kruh 3', owner: 'Eva' }))).toBeTruthy();
  });

  it('says that who went through the course is not shown', async () => {
    await open();
    expect(screen.getByText(t('people.progress'))).toBeTruthy();
  });
});

describe('choosing a chapter', () => {
  it('says that chapters of others are missing', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: t('editor.chapters.add') }));
    const dialog = await screen.findByRole('dialog', { name: t('picker.title') });
    expect(within(dialog).getByText(t('picker.hintShared'))).toBeTruthy();
  });
});

describe('the grants are read again once the chapters of the course change', () => {
  const addAndSave = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: t('editor.chapters.add') }));
    const dialog = await screen.findByRole('dialog', { name: t('picker.title') });
    await user.click(await within(dialog).findByRole('button', { name: /Nová/ }));
    await user.click(within(dialog).getByRole('button', { name: t('picker.pick') }));
    await waitFor(() => expect(rows()).toHaveLength(4));
    await user.click(screen.getByRole('button', { name: t('editor.save') }));
  };

  it('a saved chapter the only grant does not reach is said so, and nothing is said of it before that read', async () => {
    const user = await open();
    await waitFor(() => expect(rows()[0]!.textContent).toContain(t('editor.chapters.seen.yes')));
    let answer!: () => void;
    grantsGate = new Promise<void>((resolve) => (answer = resolve));
    grantsAfterPut = [grant('a', { unreachedChapterIds: ['c2', 'c9'] })];
    await addAndSave(user);
    await waitFor(() => expect(showToast).toHaveBeenCalled());
    expect(rows()[3]!.textContent).not.toContain(t('editor.chapters.seen.yes'));
    expect(rows()[3]!.textContent).not.toContain(t('editor.chapters.seen.no'));
    // The grants' own list says nothing of the reach from the old answer either.
    expect(screen.queryByText(t('access.reach.count', { reached: 3, total: 4 }))).toBeNull();
    answer();
    await waitFor(() => expect(rows()[3]!.textContent).toContain(t('editor.chapters.seen.no')));
    expect(screen.getByText(t('access.reach.count', { reached: 2, total: 4 }))).toBeTruthy();
  });
});

describe('a question about owners while something is not known or on its way', () => {
  const ask = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    const list = screen.getByRole('list', { name: t('owners.list') });
    await user.click(within(list).getByRole('button', { name: t('owners.remove', { name }) }));
    return screen.findByRole('alertdialog');
  };

  it('leaving with the grants not read says the warning on one’s own grants conditionally', async () => {
    grants = 'fail';
    const user = await open();
    await screen.findByText(t('access.error'));
    const dialog = await ask(user, 'Alice');
    expect(dialog.textContent).toContain(t('owners.confirm.ownGrantsIfAny'));
    expect(dialog.textContent).not.toContain(t('owners.confirm.ownGrants'));
  });

  it('stays until the answer: "Ponechat" and Escape do not close it, and a refusal is read in it', async () => {
    put = 'conflict';
    let answer!: () => void;
    putGate = new Promise<void>((resolve) => (answer = resolve));
    const user = await open();
    const dialog = await ask(user, 'Dana');
    await user.click(within(dialog).getByRole('button', { name: t('owners.confirm.remove') }));
    await user.click(within(dialog).getByRole('button', { name: t('owners.confirm.keep') }));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('alertdialog', { name: t('owners.confirm.title') })).toBeTruthy();
    answer();
    expect(await screen.findByRole('alertdialog', { name: t('editor.conflict.title') })).toBeTruthy();
  });
});

describe('several groups of other teachers', () => {
  it('are each named in a question with their owner, deleted ones counted', async () => {
    groups = [];
    const to = (id: string, names: Record<string, unknown>) =>
      grant(id, { target: { type: 'group', groupId: `g-${id}` }, ...names });
    grants = [
      to('x', { groupName: 'Kruh 7', groupOwnerName: 'Dana' }),
      to('y', { groupName: null }),
      to('z', { groupName: null }),
    ];
    const user = await open();
    await waitFor(() => expect(rows()[0]!.textContent).toContain(t('editor.chapters.seen.yes')));
    await user.click(screen.getByRole('button', { name: t('editor.delete.button') }));
    const dialog = await screen.findByRole('alertdialog');
    const named = t('access.target.groupOwned', { name: 'Kruh 7', owner: 'Dana' });
    const targets = `${named}, ${t('access.target.groupsGone', { count: 2 })}`;
    expect(dialog.textContent).toContain(t('editor.delete.goes.grants', { targets }));
  });
});

// What the course's grants give students of one chapter: the line of the chapter and every question read this.
describe('what a chapter gives the students', () => {
  const published = { chapterId: 'c1', state: 'published' as const };
  const draft = { chapterId: 'c1', state: 'draft' as const };
  const now = Date.parse('2027-03-01T12:00:00Z');
  const holds = {};
  const over = { validTo: '2027-02-01T00:00:00Z' };
  const later = { validFrom: '2027-04-01T00:00:00Z' };
  const latest = { validFrom: '2027-05-01T00:00:00Z' };
  const misses = { unreachedChapterIds: ['c1'] };

  it.each([
    ['a holding grant', published, [holds], 'now', [holds], undefined],
    ['holding, over and to come', published, [over, later, holds], 'now', [later, holds], undefined],
    [
      'only grants to come: from the first',
      published,
      [latest, over, later],
      'later',
      [latest, later],
      later.validFrom,
    ],
    ['only a grant that is over', published, [over], 'never', [], undefined],
    ['a grant that misses it', published, [misses], 'never', [], undefined],
    ['no grant', published, [], 'never', [], undefined],
    ['a draft chapter', draft, [holds, later], 'never', [], undefined],
  ])('%s', (_, chapterOf, list, when, reaching, from) => {
    expect(gives(chapterOf, list, now)).toEqual({ when, grants: reaching, ...(from ? { from } : {}) });
  });
});

describe('the questions say what the line says', () => {
  const FROM = '2099-04-01T00:00:00Z';
  const day = () =>
    formatDate(FROM, { locale: i18n.resolvedLanguage!, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  const toCome = [grant('a', { validFrom: FROM })];
  const ended = [grant('a', { validTo: '2000-01-01T00:00:00Z' })];
  const ready = async () => {
    const user = await open();
    await waitFor(() => expect(rows()[1]!.textContent).toContain(t('editor.chapters.seen.no')));
    await screen.findByRole('list', { name: t('access.list') });
    return user;
  };
  const deletion = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: t('editor.delete.button') }));
    return screen.findByRole('alertdialog');
  };
  const grantRemoval = async (user: ReturnType<typeof userEvent.setup>) => {
    const list = screen.getByRole('list', { name: t('access.list') });
    await user.click(within(list).getByRole('button'));
    return screen.findByRole('alertdialog');
  };

  // The chapter's own accesses are not read here: a published chapter of a published course may have readers anyway.
  it.each([
    ['a chapter the course grants to nobody', 'Kmen', undefined],
    ['a chapter whose only access is over', 'Mozeček', ended],
  ])('%s of a published course is asked about all the same', async (_, name, list) => {
    if (list) grants = list;
    const user = await ready();
    await user.click(removeChapter(name));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain(t('editor.chapters.removeDialog.leaves'));
    expect(dialog.textContent).toContain(t('editor.chapters.removeDialog.later'));
    expect(dialog.textContent).not.toContain(t('editor.chapters.removeDialog.access'));
    await user.click(within(dialog).getByRole('button', { name: t('editor.chapters.removeDialog.keep') }));
    expect(rows()).toHaveLength(3);
  });

  it.each([
    ['a draft chapter of a published course', 'published' as const, 'Kůra'],
    ['a chapter a draft course grants to nobody', 'draft' as const, 'Kmen'],
  ])('%s goes at once: nobody loses it', async (_, state, name) => {
    course = { ...baseCourse(), state };
    const user = await ready();
    await user.click(removeChapter(name));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(rows()).toHaveLength(2);
  });

  it('access still to come: the chapter’s removal says from which day it would be lost', async () => {
    grants = toCome;
    const user = await ready();
    await user.click(removeChapter('Mozeček'));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain(t('editor.chapters.removeDialog.accessLater', { date: day() }));
    expect(dialog.textContent).toContain(t('editor.chapters.removeDialog.leaves'));
    expect(dialog.textContent).not.toContain(t('editor.chapters.removeDialog.gone'));
    expect(dialog.textContent).not.toContain(t('editor.chapters.removeDialog.access'));
  });

  it('access still to come: deleting the course and removing the access say the day', async () => {
    grants = toCome;
    const user = await ready();
    let dialog = await deletion(user);
    expect(dialog.textContent).toContain(t('editor.delete.goes.accessLater', { date: day(), names: '„Mozeček“' }));
    expect(dialog.textContent).not.toContain(t('editor.delete.goes.access', { names: '„Mozeček“' }));
    await user.keyboard('{Escape}');
    dialog = await grantRemoval(user);
    expect(dialog.textContent).toContain(t('access.remove.later', { date: day(), names: 'Mozeček' }));
    expect(dialog.textContent).not.toContain(t('access.remove.chapters', { names: 'Mozeček' }));
  });

  it('chapters that open on different days: the one day is said to be the earliest', async () => {
    grants = [...toCome, grant('b', { unreachedChapterIds: ['c1'], validFrom: '2099-05-01T00:00:00Z' })];
    const user = await open();
    await screen.findByRole('list', { name: t('access.list') });
    const dialog = await deletion(user);
    await waitFor(() => expect(dialog.textContent).toContain(`nejdřív od ${day()}`));
    expect(dialog.textContent).toContain('„Mozeček“, „Kmen“');
  });

  it('access that is over: nothing of the chapters is said lost', async () => {
    impact = { students: 0, everyone: false, from: null, chapters: [] };
    grants = ended;
    const user = await ready();
    let dialog = await deletion(user);
    expect(dialog.textContent).not.toContain('„Mozeček“');
    await user.keyboard('{Escape}');
    dialog = await grantRemoval(user);
    expect(dialog.textContent).toContain(t('access.remove.over'));
    expect(dialog.textContent).not.toContain('Mozeček');
  });

  it('offline, a read that waits for the connection says nothing of the new chapters', async () => {
    const user = await ready();
    await user.click(screen.getByRole('button', { name: t('editor.chapters.add') }));
    const picker = await screen.findByRole('dialog', { name: t('picker.title') });
    await user.click(await within(picker).findByRole('button', { name: /Nová/ }));
    await user.click(within(picker).getByRole('button', { name: t('picker.pick') }));
    await waitFor(() => expect(rows()).toHaveLength(4));
    let answer!: () => void;
    putGate = new Promise<void>((resolve) => (answer = resolve));
    try {
      await user.click(screen.getByRole('button', { name: t('editor.save') }));
      await waitFor(() => expect(puts).toHaveLength(1));
      onlineManager.setOnline(false);
      answer();
      await waitFor(() => expect(rows()[3]!.textContent).toContain('Nová'));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(rows()[3]!.textContent).not.toContain(t('editor.chapters.seen.yes'));
      expect(rows()[0]!.textContent).not.toContain(t('editor.chapters.seen.yes'));
    } finally {
      onlineManager.setOnline(true);
    }
  });
});
