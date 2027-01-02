// @vitest-environment jsdom
// CH-078: the sample is read with plain requests, so a session that ended or is still being restored does not hold it.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';

const sent: (string | null)[] = [];
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  sent.push(new Headers(init?.headers).get('Authorization'));
  const body = String(input).endsWith('/status')
    ? { available: true }
    : {
        name: 'Stehenní kost',
        description: null,
        content: { blocks: [] },
        mainModelId: null,
        subchapterModels: [],
        mainAreas: [],
        models: [],
      };
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('bart-sub', ['student'])).restore();
  i18n = await loadI18n();
  await import('../../src/sample/PublicSample');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the public sample page for someone with a session', () => {
  it('asks without a token', async () => {
    vi.stubGlobal('fetch', fetchSpy);
    render(remote(i18n, '/chapters/sample'));
    await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' });
    expect(sent).toEqual([null, null]);
  });
});
