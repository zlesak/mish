import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@mish/api-client';
import { createGrant, grantInput, type OpenGrant } from '../src/grant';

const chosen = { kind: 'all', groupId: null, studentId: undefined, from: '', to: '' } as const;

describe('grantInput', () => {
  beforeAll(() => vi.stubEnv('TZ', 'Europe/Prague'));
  afterAll(() => vi.unstubAllEnvs());

  it('asks for what is missing', () => {
    expect(grantInput({ ...chosen, kind: null })).toEqual({ problems: { kind: true } });
    expect(grantInput({ ...chosen, kind: 'group' })).toEqual({ problems: { group: true } });
    expect(grantInput({ ...chosen, kind: 'user' })).toEqual({ problems: { student: true } });
  });

  it('names the day that is wrong', () => {
    expect(grantInput({ ...chosen, from: '2027-06-02', to: '2027-06-01' })).toEqual({ problems: { to: 'order' } });
    expect(grantInput({ ...chosen, kind: null, from: '2027-02-31' })).toEqual({
      problems: { kind: true, from: 'invalid' },
    });
  });

  it('only the target of the chosen kind, and only the days that are there', () => {
    const rest = { groupId: 'g1', studentId: 's1' };
    expect(grantInput({ ...chosen, ...rest })).toEqual({ input: { target: { type: 'all-authenticated' } } });
    expect(grantInput({ ...chosen, ...rest, kind: 'group', to: '2027-06-01' })).toEqual({
      input: { target: { type: 'group', groupId: 'g1' }, validTo: '2027-06-01T21:59:59.999Z' },
    });
    expect(grantInput({ ...chosen, ...rest, kind: 'user', from: '2027-01-01' })).toEqual({
      input: { target: { type: 'user', userId: 's1' }, validFrom: '2026-12-31T23:00:00.000Z' },
    });
  });
});

describe('createGrant', () => {
  const input = { target: { type: 'all-authenticated' as const } };
  const request = (open: Map<string, OpenGrant>) => ({
    input,
    open,
    userId: 'me',
    known: [],
    read: vi.fn(async () => []),
    send: vi.fn(async (_input: unknown, _options: RequestInit) => ({ id: 'gr1' })),
  });

  it('a lost answer keeps the key until the outcome is known', async () => {
    const open = new Map<string, OpenGrant>();
    const first = request(open);
    first.send.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await createGrant(first)).toEqual({ result: 'unknown' });
    expect(open.size).toBe(1);
    const second = request(open);
    second.read.mockResolvedValue([{ id: 'gr1', ...input }] as never);
    expect(await createGrant(second)).toEqual({ result: 'added', already: false });
    expect(second.send.mock.calls[0]?.[1]).toEqual(first.send.mock.calls[0]?.[1]);
    expect(open.size).toBe(0);
  });

  it('the list of the page stands in when the read before the create fails', async () => {
    const asked = request(new Map());
    asked.read.mockRejectedValueOnce(new Error('no list'));
    expect(await createGrant({ ...asked, known: [{ id: 'gr1', ...input }] })).toEqual({
      result: 'added',
      already: true,
    });
  });

  it('a refusal is handed back', async () => {
    const error = new ApiError({ type: 't', title: 't', status: 403, code: 'NOT_PERMITTED' });
    const asked = request(new Map());
    asked.send.mockRejectedValueOnce(error);
    expect(await createGrant(asked)).toEqual({ result: 'failed', error });
  });
});
