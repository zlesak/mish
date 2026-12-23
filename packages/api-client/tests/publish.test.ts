import { describe, expect, it, vi } from 'vitest';
import { ApiError, isUnanswered, nextVersion, publishSaved } from '../src';

const refused = (status: number, code: string) => Object.assign(Object.create(ApiError.prototype), { status, code });
const lost = new TypeError('Failed to fetch');
const fail = (error: unknown) => () => Promise.reject(error);
const holds = (version: number, state: string) => () => Promise.resolve({ version, state });

describe('publishSaved', () => {
  it('a publish that answered is published, without a read', async () => {
    const read = vi.fn(holds(4, 'draft'));
    await expect(publishSaved(() => Promise.resolve(), read, 4)).resolves.toBe('published');
    expect(read).not.toHaveBeenCalled();
  });

  it('a version conflict is a change by someone else', async () => {
    const read = vi.fn(holds(4, 'draft'));
    await expect(publishSaved(fail(refused(409, 'VERSION_CONFLICT')), read, 4)).resolves.toBe('changed');
    expect(read).not.toHaveBeenCalled();
  });

  it('a refusal is thrown', async () => {
    const error = refused(422, 'MODEL_NOT_PUBLISHED');
    await expect(publishSaved(fail(error), holds(9, 'published'), 4)).rejects.toBe(error);
  });

  it.each([
    { found: holds(5, 'published'), outcome: 'published' },
    { found: holds(4, 'published'), outcome: 'published' },
    { found: holds(6, 'published'), outcome: 'changed' },
    { found: holds(5, 'draft'), outcome: 'changed' },
    { found: fail(lost), outcome: 'unknown' },
  ])('without an answer the object is read: $outcome', async ({ found, outcome }) => {
    await expect(publishSaved(fail(lost), found, 4)).resolves.toBe(outcome);
  });

  it('a request stopped because someone else signed in is thrown, without a read as them', async () => {
    const error = Object.assign(new Error('x'), { name: 'SessionUserChangedError' });
    const read = vi.fn(holds(5, 'published'));
    await expect(publishSaved(fail(error), read, 4)).rejects.toBe(error);
    expect(read).not.toHaveBeenCalled();
  });

  it('without an answer, and still at the saved version as a draft, the failure is thrown', async () => {
    await expect(publishSaved(fail(lost), holds(4, 'draft'), 4)).rejects.toBe(lost);
  });

  it('no answer, a server error and 408 do not tell whether the request was done', () => {
    expect([lost, refused(503, 'X'), refused(408, 'X'), refused(409, 'X')].map(isUnanswered)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });
});

describe('nextVersion', () => {
  it('is the version the editor opened with, without a read, when no publish is unknown', async () => {
    const read = vi.fn(holds(9, 'draft'));
    await expect(nextVersion(read, 3)).resolves.toBe(3);
    expect(read).not.toHaveBeenCalled();
  });

  it('after an unknown publish of version 4 it is 4 while the object is still that draft', async () => {
    await expect(nextVersion(holds(4, 'draft'), 3, 4)).resolves.toBe(4);
  });

  it.each([holds(5, 'published'), holds(4, 'published'), holds(5, 'draft'), holds(6, 'published')])(
    'refuses as a version conflict when the object is anything else',
    async (found) => {
      await expect(nextVersion(found, 3, 4)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    },
  );

  it('fails when the object cannot be read, so nothing is written', async () => {
    await expect(nextVersion(fail(lost), 3, 4)).rejects.toBe(lost);
  });
});
