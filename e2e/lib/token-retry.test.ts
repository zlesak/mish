import { describe, expect, it, vi } from 'vitest';
import { grantWithRetry, type GrantResponse } from './token-retry';

const answer = (status: number, body: unknown): GrantResponse => ({
  status: () => status,
  text: async () => JSON.stringify(body),
});
const noWait = async () => undefined;

describe('password grant of the e2e API clients', () => {
  it('retries the 400 of simultaneous grants and returns the token', async () => {
    const grant = vi
      .fn<() => Promise<GrantResponse>>()
      .mockResolvedValueOnce(answer(400, { error: 'invalid_grant' }))
      .mockResolvedValueOnce(answer(200, { access_token: 'token-for-tests' }));
    await expect(grantWithRetry('alice', grant, 3, noWait)).resolves.toBe('token-for-tests');
    expect(grant).toHaveBeenCalledTimes(2);
  });

  it("a 401 fails at once with Keycloak's message (no pile of failed logins, no lockout)", async () => {
    const grant = vi.fn(async () =>
      answer(401, { error: 'invalid_grant', error_description: 'Invalid user credentials' }),
    );
    await expect(grantWithRetry('alice', grant, 3, noWait)).rejects.toThrow(/HTTP 401 .*Invalid user credentials/);
    expect(grant).toHaveBeenCalledTimes(1);
  });

  it('a 400 that keeps coming fails after the attempts, with the body', async () => {
    const grant = vi.fn(async () => answer(400, { error: 'invalid_grant', error_description: 'Account disabled' }));
    await expect(grantWithRetry('alice', grant, 3, noWait)).rejects.toThrow(/HTTP 400 .*Account disabled/);
    expect(grant).toHaveBeenCalledTimes(3);
  });
});
