// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LearningCollector } from '../src/collector';

const state = vi.hoisted(() => ({
  flag: true,
  roles: ['student'] as string[] | null,
  /** What GET /api/analytics/me/data answers about the objection (a status code = an error, 0 = network error). */
  objection: false as boolean | number,
  id: 'u-1',
  /** When set, every /me/data answer waits here until a test resolves it. */
  held: null as ((objection: boolean) => void)[] | null,
}));
vi.mock('@mish/flags/web', () => ({
  useFlag: () => state.flag,
  flagValue: () => state.flag,
}));
vi.mock('@mish/auth', () => ({
  getAccessToken: async () => 'test-token-1',
  useAuth: () => ({ user: state.roles === null ? undefined : { id: state.id, name: 'U', roles: state.roles } }),
}));

const { resetLearningCollector, useLearningCollector } = await import('../src/index');
const { announceLearningPreferences } = await import('../src/signal');

let seen: (LearningCollector | null)[] = [];
function Probe() {
  seen.push(useLearningCollector());
  return null;
}

const ME_DATA = '/api/analytics/me/data';
const fetchMock = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
  if (String(url) === '/release.json') return new Response(JSON.stringify({ version: '1.4.0' }), { status: 200 });
  if (String(url) === ME_DATA && state.held !== null) {
    const held = state.held;
    const objection = await new Promise<boolean>((resolve) => held.push(resolve));
    return new Response(JSON.stringify({ objection: { objection, since: null } }), { status: 200 });
  }
  if (String(url) === ME_DATA && state.objection === 0) throw new TypeError('Failed to fetch');
  if (String(url) === ME_DATA)
    return typeof state.objection === 'number'
      ? new Response('{}', { status: state.objection })
      : new Response(
          JSON.stringify({
            collection: { collect: true, client: true },
            objection: { objection: state.objection, since: state.objection ? '2026-12-01T10:00:00Z' : null },
            retentionDays: 395,
            oldestRecord: null,
            categories: [],
          }),
          { status: 200 },
        );
  return new Response(null, { status: 202 });
});
const urls = () => fetchMock.mock.calls.map((c) => String(c[0]));

beforeEach(() => {
  state.flag = true;
  state.roles = ['student'];
  state.objection = false;
  state.id = 'u-1';
  state.held = null;
  seen = [];
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  resetLearningCollector();
  vi.unstubAllGlobals();
});

async function mount() {
  await act(async () => {
    render(<Probe />);
  });
  // The loader awaits release.json and the dynamic import.
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

describe('useLearningCollector (AN-046, R74, AN-012)', () => {
  it('AN-046: with analytics.client on, a student without an objection gets the collector (one ask, release.json once)', async () => {
    await mount();
    expect(seen.at(-1)).not.toBeNull();
    expect(urls()).toEqual([ME_DATA, '/release.json']);
  });

  it('AN-046 / R74: with analytics.client off nothing loads: no release.json, no collector chunk, null', async () => {
    state.flag = false;
    await mount();
    expect(seen.every((c) => c === null)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('AN-012: a teacher, an admin, a user without the student role and an anonymous visitor get null and load nothing', async () => {
    // MINOR-4: a signed-in user without the student role (none at all) gets nothing either: the matrix would 403.
    for (const roles of [['student', 'teacher'], ['student', 'admin'], [], null]) {
      state.roles = roles;
      seen = [];
      await mount();
      cleanup();
      expect(
        seen.every((c) => c === null),
        String(roles),
      ).toBe(true);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a page without a release version (dev server) runs no collector', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('not found', { status: 404 }));
    await mount();
    expect(seen.every((c) => c === null)).toBe(true);
  });
});

/** Hides the page: the collector sends what it holds at once (AN-046), unless it may not. */
async function hide() {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
}
const batches = () => urls().filter((u) => u === '/api/learning-events');
const dwell = { kind: 'subchapter-dwell', chapterId: 'ch-1', subchapterId: 's-1', durationMs: 1000 } as const;

describe('the objection in the browser (AN-8, AN-050, R74)', () => {
  it('AN-050: with an objection nothing loads: one ask with the token in the header and no query, no release.json, null', async () => {
    state.objection = true;
    await mount();
    expect(seen.every((c) => c === null)).toBe(true);
    expect(urls()).toEqual([ME_DATA]);
    const init = fetchMock.mock.calls[0]![1]!;
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer test-token-1');
    expect(init.credentials).toBe('omit');
  });

  it('AN-050: an objection announced by the profile stops the running collector at once: what it held is not sent', async () => {
    await mount();
    const collector = seen.at(-1)!;
    expect(collector).not.toBeNull();
    collector.push(dwell);
    await act(async () => announceLearningPreferences(true));
    expect(seen.at(-1)).toBeNull();
    await hide();
    expect(batches()).toEqual([]);
    // control: the same collector sends again once the objection is taken back (no reload, no second ask)
    await act(async () => announceLearningPreferences(false));
    expect(seen.at(-1)).toBe(collector);
    collector.push(dwell);
    await hide();
    expect(batches()).toHaveLength(1);
    expect(urls().filter((u) => u === ME_DATA)).toHaveLength(1);
  });

  it('AN-050: taking the objection back in the profile starts the collector on this page without a reload', async () => {
    state.objection = true;
    await mount();
    expect(seen.at(-1)).toBeNull();
    await act(async () => announceLearningPreferences(false));
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    expect(seen.at(-1)).not.toBeNull();
    expect(urls()).toEqual([ME_DATA, '/release.json']);
  });

  it.each([
    ['an error status', 503],
    ['a network error', 0],
  ])('AN-050: an unknown state (%s) counts as an objection; the next mount asks again', async (_, failure) => {
    state.objection = failure;
    await mount();
    expect(seen.every((c) => c === null)).toBe(true);
    expect(urls()).toEqual([ME_DATA]);
    cleanup();
    state.objection = false;
    seen = [];
    await mount();
    expect(seen.at(-1)).not.toBeNull();
    expect(urls()).toEqual([ME_DATA, ME_DATA, '/release.json']);
  });

  it('AN-050 (race): an objection announced while the ask is in flight is not overwritten by the older answer', async () => {
    state.held = [];
    await mount();
    await vi.waitFor(() => expect(state.held).toHaveLength(1));
    await act(async () => announceLearningPreferences(true));
    await act(async () => {
      state.held![0]!(false);
      await new Promise((resolve) => setTimeout(resolve, 0));
      await vi.dynamicImportSettled();
    });
    expect(seen.at(-1)).toBeNull();
    expect(urls()).toEqual([ME_DATA]);
  });

  it('AN-050 (race): an answer for the previous user is not stored for the one signed in now', async () => {
    state.held = [];
    await mount();
    await vi.waitFor(() => expect(state.held).toHaveLength(1));
    cleanup();
    state.id = 'u-2';
    seen = [];
    await mount();
    await vi.waitFor(() => expect(state.held).toHaveLength(2));
    // u-1's answer (no objection) arrives first; u-2's own answer (objection) is still pending
    await act(async () => {
      state.held![0]!(false);
      await new Promise((resolve) => setTimeout(resolve, 0));
      await vi.dynamicImportSettled();
    });
    expect(seen.at(-1)).toBeNull();
    await act(async () => {
      state.held![1]!(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(seen.at(-1)).toBeNull();
    expect(urls()).toEqual([ME_DATA, ME_DATA]);
  });
});
