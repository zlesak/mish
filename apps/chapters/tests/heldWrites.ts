import { act } from '@testing-library/react';
import { onTestFinished, vi } from 'vitest';

/** Holds every write until let go and then refuses it (403); reads are answered as before. */
export function heldWrites() {
  const real = globalThis.fetch;
  const sent: string[] = [];
  let release!: () => void;
  let gate = new Promise<void>((resolve) => (release = resolve));
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (method === 'GET') return real(input, init);
    sent.push(method);
    await gate;
    gate = new Promise<void>((resolve) => (release = resolve));
    const problem = { type: 'about:blank', title: 'x', status: 403, code: 'NOT_PERMITTED' };
    return new Response(JSON.stringify(problem), { status: 403, headers: { 'Content-Type': 'application/json' } });
  });
  onTestFinished(() => void vi.stubGlobal('fetch', real));
  return { sent, refuse: () => act(async () => release()) };
}
