import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHOICE,
  MAX_PUBLISH_TARGETS,
  NO_READERS,
  publishAccess,
  readersOf,
  type PublishChoice,
} from '../../src/access/publish-choice';

// #248, CRS-023: what the publish dialog sends as `access` (the server checks it all again).
const grant = (type: 'group' | 'all-authenticated', origin: 'direct' | 'course' = 'direct') => ({
  id: `${type}-${origin}`,
  chapterId: 'c1',
  target: type === 'group' ? { type, groupId: 'g9' } : { type },
  origin: { type: origin },
  validFrom: null,
  validTo: null,
  active: true,
});
const selected = (over: Partial<PublishChoice> = {}): PublishChoice => ({
  ...DEFAULT_CHOICE,
  audience: 'selected',
  groups: [{ id: 'g1', name: 'G' }],
  ...over,
});

describe('publishAccess (#248)', () => {
  it('CRS-013: the default adds nobody; "all signed-in" only when chosen', () => {
    expect(publishAccess(DEFAULT_CHOICE)).toEqual({ ok: true, access: { audience: 'existing' } });
    expect(publishAccess({ ...DEFAULT_CHOICE, audience: 'all-authenticated' })).toEqual({
      ok: true,
      access: { audience: 'all-authenticated' },
    });
    // Chosen groups are not sent once the teacher went back to "all".
    expect(publishAccess({ ...selected(), audience: 'all-authenticated' })).toEqual({
      ok: true,
      access: { audience: 'all-authenticated' },
    });
  });

  it('CRS-023: selected groups and students → targets; the days become the first and the last instant (local)', () => {
    const result = publishAccess(
      selected({ students: [{ id: 'erik', name: 'Erik' }], from: '2027-02-01', to: '2027-02-28' }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.access).toMatchObject({
      audience: 'selected',
      targets: [
        { type: 'group', groupId: 'g1' },
        { type: 'user', userId: 'erik' },
      ],
    });
    expect(new Date(result.access.validFrom!).getDate()).toBe(1);
    expect(new Date(result.access.validTo!).getMilliseconds()).toBe(999);
    expect(
      publishAccess(selected()).ok && 'validFrom' in (publishAccess(selected()) as { access: object }).access,
    ).toBe(false);
  });

  it('CRS-023: nobody chosen, too many, "do" before "od" → a problem, nothing to send', () => {
    expect(publishAccess(selected({ groups: [] }))).toEqual({ ok: false, problem: 'none-chosen' });
    const many = Array.from({ length: MAX_PUBLISH_TARGETS + 1 }, (_, i) => ({ id: `g${i}`, name: `G${i}` }));
    expect(publishAccess(selected({ groups: many }))).toEqual({ ok: false, problem: 'too-many' });
    expect(publishAccess(selected({ from: '2027-03-01', to: '2027-02-01' }))).toEqual({ ok: false, problem: 'order' });
  });
});

// #990: a chapter that already has an access is never opened to more readers by a mere confirmation.
describe('publishAccess and the access the chapter has (#990)', () => {
  const untouched = DEFAULT_CHOICE;

  it('CRS-013: without any access the default is nobody', () => {
    expect(readersOf([])).toEqual(NO_READERS);
    expect(NO_READERS).toEqual({ keeps: false, fallback: 'none', nobody: true });
    // "Nobody" picked before the chapter got an access means "as it is" afterwards.
    expect(publishAccess({ ...DEFAULT_CHOICE, audience: 'none' }, readersOf([grant('group')]))).toEqual({
      ok: true,
      access: { audience: 'existing' },
    });
  });

  it('CRS-023: a direct "all signed-in" that does not apply now preselects nobody', () => {
    const readers = readersOf([{ ...grant('all-authenticated'), active: false }]);
    expect(readers).toEqual({ keeps: true, fallback: 'none', nobody: true });
    expect(publishAccess(DEFAULT_CHOICE, readers)).toEqual({ ok: true, access: { audience: 'existing' } });
    expect(publishAccess({ ...DEFAULT_CHOICE, audience: 'all-authenticated' }, readers)).toEqual({
      ok: true,
      access: { audience: 'all-authenticated' },
    });
  });

  it.each([
    ['a group', [grant('group')]],
    ["a course's group", [grant('group', 'course')]],
    ["a course's grant to everybody", [grant('all-authenticated', 'course')]],
  ])('CRS-023: with %s the choice is "selected" and confirming adds nothing', (_, grants) => {
    const readers = readersOf(grants);
    expect(readers).toEqual({ keeps: true, fallback: 'selected', nobody: false });
    expect(publishAccess(untouched, readers)).toEqual({ ok: true, access: { audience: 'existing' } });
  });

  it('CRS-023: with a direct grant to everybody confirming adds nothing either', () => {
    const readers = readersOf([grant('all-authenticated'), grant('group')]);
    expect(readers).toEqual({ keeps: true, fallback: 'all-authenticated', nobody: false });
    expect(publishAccess(untouched, readers)).toEqual({ ok: true, access: { audience: 'existing' } });
  });

  it('CRS-023: what the author chooses on top is sent; days without anybody are not ignored', () => {
    const readers = readersOf([grant('group')]);
    expect(publishAccess({ ...untouched, audience: 'all-authenticated' }, readers)).toEqual({
      ok: true,
      access: { audience: 'all-authenticated' },
    });
    expect(publishAccess({ ...untouched, groups: [{ id: 'g1', name: 'G' }] }, readers)).toEqual({
      ok: true,
      access: { audience: 'selected', targets: [{ type: 'group', groupId: 'g1' }] },
    });
    expect(publishAccess({ ...untouched, from: '2027-02-01' }, readers)).toEqual({
      ok: false,
      problem: 'none-chosen',
    });
  });
});
