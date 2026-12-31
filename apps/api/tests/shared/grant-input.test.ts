import { describe, expect, it, vi } from 'vitest';
import { parseGrantInput, type AccessGrantInput } from '../../src/shared/grant-input';

const group = vi.fn(async (id: string) => (id === 'mine' ? { id, name: 'Mine' } : null));
const parse = (input: AccessGrantInput) => parseGrantInput(input, group);
const invalid = (...errors: [string, string][]) => ({
  ok: false,
  error: { code: 'VALIDATION_FAILED', errors: errors.map(([pointer, code]) => ({ pointer, code })) },
});
const from = '2026-01-01T10:00:00Z';

describe('parseGrantInput', () => {
  it('the target keeps only what its type needs; a missing bound is null', async () => {
    expect(await parse({ target: { type: 'user', userId: 'u', groupId: 'mine' } })).toEqual({
      ok: true,
      value: { target: { type: 'user', userId: 'u' }, group: null, validFrom: null, validTo: null },
    });
    expect(await parse({ target: { type: 'all-authenticated', userId: 'u' }, validFrom: from })).toEqual({
      ok: true,
      value: { target: { type: 'all-authenticated' }, group: null, validFrom: new Date(from), validTo: null },
    });
    expect(group).not.toHaveBeenCalled();
    expect(await parse({ target: { type: 'group', groupId: 'mine' }, validFrom: null })).toMatchObject({
      ok: true,
      value: { target: { type: 'group', groupId: 'mine' }, group: { id: 'mine', name: 'Mine' } },
    });
  });

  it('refuses a user without an id, a group that may not be granted and an empty or reversed interval', async () => {
    expect(await parse({ target: { type: 'user' } })).toEqual(
      invalid(['/target/userId', 'ACCESS_TARGET_USER_REQUIRED']),
    );
    for (const target of [{ type: 'group' }, { type: 'group', groupId: 'other' }] as const)
      expect(await parse({ target })).toEqual(invalid(['/target/groupId', 'GROUP_NOT_FOUND']));
    for (const validTo of [from, '2025-12-31T10:00:00Z'])
      expect(await parse({ target: { type: 'all-authenticated' }, validFrom: from, validTo })).toEqual(
        invalid(['/validTo', 'ACCESS_GRANT_INTERVAL_INVALID']),
      );
    expect(await parse({ target: { type: 'user' }, validFrom: from, validTo: from })).toEqual(
      invalid(['/target/userId', 'ACCESS_TARGET_USER_REQUIRED'], ['/validTo', 'ACCESS_GRANT_INTERVAL_INVALID']),
    );
  });
});
