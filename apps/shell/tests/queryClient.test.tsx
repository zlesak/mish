// @vitest-environment jsdom
// #410: the one QueryClient of the page (shell and every remote, @tanstack/react-query is an MF singleton) does not
// retry a refused request; a 401 after a dismissed re-login does not bring the dialog back.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// Each test imports a fresh @mish/auth (vi.resetModules); the first import can take seconds on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });
import { ApiError, retryUnlessRefused } from '@mish/api-client';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { createQueryClient } from '../src/queryClient';
import { freshAuth, tokensFor } from './auth';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/button')]);
}, 60_000);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const shell = (key: string) => i18n.t(key, { ns: 'shell' });

describe('createQueryClient (#410)', () => {
  it('queries retry unless refused by default; mutations keep TanStack’s default (no retry)', () => {
    const defaults = createQueryClient().getDefaultOptions();
    expect(defaults.queries?.retry).toBe(retryUnlessRefused);
    expect(defaults.mutations?.retry).toBeUndefined();
  });

  // Through useQuery, which takes the client's default `retry` (QueryClient.query would not retry at all).
  it.each([
    ['a 404 fails after one request', 404, 'NOT_FOUND', 1],
    ['a 503 is asked again: 1 + 3 retries', 503, 'SERVICE_UNAVAILABLE', 4],
  ])('a query of a page: %s', async (_, status, code, requests) => {
    const client = createQueryClient();
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retryDelay: 0 } });
    const queryFn = vi.fn(async () => {
      throw new ApiError({ type: 'about:blank', title: code, status, code });
    });
    function Page() {
      const query = useQuery({ queryKey: ['page'], queryFn });
      return <p>{query.isError ? `failed ${(query.error as ApiError).status}` : 'loading'}</p>;
    }
    render(
      <QueryClientProvider client={client}>
        <Page />
      </QueryClientProvider>,
    );
    expect(await screen.findByText(`failed ${status}`)).toBeTruthy();
    expect(queryFn).toHaveBeenCalledTimes(requests);
  });
});

describe('a dismissed re-login (#410)', () => {
  it('the query that waited gets its 401 once; no retry reopens the dialog', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchMock = vi.fn<typeof fetch>();
    // The token is refused, the refresh too (fakeKeycloak: invalid_grant): the session has ended.
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
    fetchMock.mockResolvedValue(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const setup = await freshAuth(tokensFor('alice', ['teacher']));
    // Imported after freshAuth: the request path and the dialog use the fresh @mish/auth.
    const { apiFetch } = await import('@mish/api-client');
    const { SessionExpiredDialog } = await import('../src/auth/SessionExpiredDialog');
    const { createQueryClient: fresh } = await import('../src/queryClient');
    setup.port.completeSignin.mockResolvedValueOnce({ tokens: tokensFor('alice', ['teacher']), returnTo: '/' });
    await setup.client.restore();

    const client = fresh();
    function Results() {
      const query = useQuery({
        queryKey: ['results'],
        queryFn: () => apiFetch<unknown>('/api/results', { method: 'GET' }),
        retryDelay: 0,
      });
      if (query.isError) return <p>{`failed ${(query.error as { status?: number }).status}`}</p>;
      return <p>{query.isPending ? 'loading' : 'loaded'}</p>;
    }
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <Results />
          <SessionExpiredDialog />
        </QueryClientProvider>
      </I18nextProvider>,
    );

    await screen.findByRole('alertdialog', {}, { timeout: 10_000 });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: shell('session.later') })));

    expect(await screen.findByText('failed 401', {}, { timeout: 10_000 })).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(setup.client.getState()).toMatchObject({ status: 'expired', dismissed: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
