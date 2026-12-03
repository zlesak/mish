// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LearningCollector } from './collector';

const state = vi.hoisted(() => ({
  flag: true,
  roles: ['student'] as string[] | null,
}));
vi.mock('@mish/flags/web', () => ({
  useFlag: () => state.flag,
  flagValue: () => state.flag,
}));
vi.mock('@mish/auth', () => ({
  getAccessToken: async () => 'test-token-1',
  useAuth: () => ({ user: state.roles === null ? undefined : { sub: 'u-1', roles: state.roles } }),
}));

const { resetLearningCollector, useLearningCollector } = await import('./index');

let seen: (LearningCollector | null)[] = [];
function Probe() {
  seen.push(useLearningCollector());
  return null;
}

const fetchMock = vi.fn(async (url: string | URL | Request) =>
  String(url) === '/release.json'
    ? new Response(JSON.stringify({ version: '1.4.0' }), { status: 200 })
    : new Response(null, { status: 202 }),
);

beforeEach(() => {
  state.flag = true;
  state.roles = ['student'];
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
  it('AN-046: with analytics.client on, a student gets the collector (release.json read once, no other request)', async () => {
    await mount();
    expect(seen.at(-1)).not.toBeNull();
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toEqual(['/release.json']);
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
