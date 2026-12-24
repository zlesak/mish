// @vitest-environment jsdom
// #724: the choices of a group and a course in the results are read page by page, up to a limit they say.
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { useScopeLists } from '../../src/results/scopeLists';
import { fakeAuth, tokensFor } from '../auth';

let groupsTotal = 250;
/** A page that fails. */
let failing = -1;
let moved = false;
const asked: string[] = [];
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  const page = Number(url.searchParams.get('page'));
  const total = url.pathname === '/api/groups' ? groupsTotal : 120;
  if (page === failing) return new Response('{}', { status: 503 });
  asked.push(`${url.pathname}:${page}`);
  const elements = Array.from({ length: Math.max(0, Math.min(100, total - page * 100)) }, (_, i) => ({
    // The first of a further page is the last of the one before, where the list moved between the two reads.
    id: `x${page * 100 + i - (moved && page > 0 && i === 0 ? 1 : 0)}`,
    name: `N${String(page * 100 + i).padStart(4, '0')}`,
  }));
  return new Response(JSON.stringify({ total, page, elements }), { headers: { 'Content-Type': 'application/json' } });
});

beforeAll(async () => {
  await fakeAuth(tokensFor('root', ['admin'])).restore();
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  asked.length = 0;
});

const lists = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useScopeLists({ admin: true }), { wrapper }).result;
};

describe('the groups and courses of the results (#724)', () => {
  it('reads every page', async () => {
    groupsTotal = 250;
    const result = lists();
    await waitFor(() => expect(result.current.groups).toHaveLength(250));
    await waitFor(() => expect(result.current.courses).toHaveLength(120));
    expect(result.current.groupsRead).toMatchObject({ total: 250 });
  });

  it('stops at ten pages and keeps the real number', async () => {
    groupsTotal = 1200;
    const result = lists();
    await waitFor(() => expect(result.current.groupsRead?.elements).toHaveLength(1000));
    expect(result.current.groupsRead?.total).toBe(1200);
    expect(asked.filter((a) => a.startsWith('/api/groups'))).toHaveLength(10);
  });

  it('a further page that fails leaves what was read and the real number', async () => {
    groupsTotal = 250;
    failing = 2;
    const result = lists();
    await waitFor(() => expect(result.current.groupsRead).toBeDefined());
    expect(result.current.groupsRead).toMatchObject({ total: 250 });
    expect(result.current.groupsRead?.elements).toHaveLength(200);
    expect(result.current.groups).toHaveLength(200);
    failing = -1;
  });

  it('counts an id on two pages once, and does not read the further pages again on focus', async () => {
    groupsTotal = 250;
    moved = true;
    const result = lists();
    await waitFor(() => expect(result.current.groupsRead).toBeDefined());
    expect(result.current.groupsRead?.elements).toHaveLength(248);
    expect(result.current.groups).toHaveLength(248);
    await waitFor(() => expect(result.current.coursesRead).toBeDefined());
    asked.length = 0;
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(asked).toContain('/api/groups:0'));
    expect(asked.filter((a) => !a.endsWith(':0'))).toEqual([]);
    moved = false;
    focusManager.setFocused(undefined);
  });
});
