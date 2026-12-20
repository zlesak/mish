import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHOICE,
  MAX_PUBLISH_TARGETS,
  publishAccess,
  type PublishChoice,
} from '../../src/access/publish-choice';

// #248, CRS-023: what the publish dialog sends as `access` (the server checks it all again).
const selected = (over: Partial<PublishChoice> = {}): PublishChoice => ({
  ...DEFAULT_CHOICE,
  audience: 'selected',
  groups: [{ id: 'g1', name: 'G' }],
  ...over,
});

describe('publishAccess (#248)', () => {
  it('CRS-023: the default is all signed-in users (CRS-013), with nothing else', () => {
    expect(publishAccess(DEFAULT_CHOICE)).toEqual({ ok: true, access: { audience: 'all-authenticated' } });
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
