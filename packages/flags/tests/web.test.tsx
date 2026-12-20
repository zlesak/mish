// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebFlagName } from '../src/web-flags.js';
import { flagValue, initWebFlags, useFlag } from '../src/web.js';

function capture() {
  const warnings: { fields: Record<string, unknown>; message: string }[] = [];
  return {
    warnings,
    logger: { warn: (fields: Record<string, unknown>, message: string) => warnings.push({ fields, message }) },
  };
}

function Probe({ name, domain = 'test' }: { name: WebFlagName; domain?: string }) {
  return <output data-testid="flag">{String(useFlag(name, domain))}</output>;
}

const json = (body: unknown, status = 200) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('web flags (OpenFeature web SDK, values from GET /api/flags)', () => {
  it('a flag switched off on the server → useFlag returns false; the request carries no cookies', async () => {
    const fetchFlags = json({ rum: false });
    await act(() => initWebFlags({ fetch: fetchFlags, logger: capture().logger, domain: 'test' }));
    render(<Probe name="rum" />);
    expect(screen.getByTestId('flag').textContent).toBe('false');
    expect(fetchFlags).toHaveBeenCalledWith('/api/flags', expect.objectContaining({ credentials: 'omit' }));
  });

  it.each([
    ['the endpoint fails', json({ code: 'INTERNAL_ERROR' }, 500)],
    ['the network fails', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch')))],
    ['the body is not flags', json(['rum'])],
  ])('when %s, the typed defaults apply and one warning is logged', async (_, fetchFlags) => {
    const log = capture();
    await act(() => initWebFlags({ fetch: fetchFlags, logger: log.logger, domain: 'test' }));
    render(<Probe name="rum" />);
    render(<Probe name="rum" />);
    expect(screen.getAllByTestId('flag').map((e) => e.textContent)).toEqual(['true', 'true']);
    expect(log.warnings).toEqual([
      {
        fields: expect.objectContaining({ 'event.dataset': 'mish.flags' }),
        message: 'feature flags unavailable, using the defaults',
      },
    ]);
  });

  it("a value of the wrong type falls back to that flag's default; unknown keys from a newer server are ignored", async () => {
    const log = capture();
    await act(() => initWebFlags({ fetch: json({ rum: 'off', future: true }), logger: log.logger, domain: 'test' }));
    render(<Probe name="rum" />);
    expect(screen.getByTestId('flag').textContent).toBe('true');
  });

  it('an unknown flag renders the default (false) and logs a warning naming it', async () => {
    const log = capture();
    await act(() => initWebFlags({ fetch: json({ rum: true }), logger: log.logger, domain: 'test' }));
    render(<Probe name={'no-such-flag' as WebFlagName} />);
    expect(screen.getByTestId('flag').textContent).toBe('false');
    expect(log.warnings).toContainEqual({
      fields: expect.objectContaining({ 'mish.flag': 'no-such-flag', 'error.code': 'FLAG_NOT_FOUND' }),
      message: 'unknown feature flag, using the default',
    });
  });

  it('F2: a component rendered before initWebFlags finishes re-renders with the server value', async () => {
    render(<Probe name="rum" domain="late" />);
    expect(screen.getByTestId('flag').textContent).toBe('true');
    await act(() => initWebFlags({ fetch: json({ rum: false }), logger: capture().logger, domain: 'late' }));
    expect(screen.getByTestId('flag').textContent).toBe('false');
  });

  it('F7: a request that never answers gives up after the timeout: defaults and one warning', async () => {
    const log = capture();
    const seen: (AbortSignal | null | undefined)[] = [];
    // Ignores the abort signal on purpose: the timeout must not depend on fetch honouring it.
    const hanging = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
      seen.push(init?.signal);
      return new Promise<Response>(() => undefined);
    });
    const started = Date.now();
    await act(() => initWebFlags({ fetch: hanging, logger: log.logger, domain: 'hang', timeoutMs: 50 }));
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(seen[0]).toBeInstanceOf(AbortSignal);
    render(<Probe name="rum" domain="hang" />);
    expect(screen.getByTestId('flag').textContent).toBe('true');
    expect(log.warnings).toEqual([
      {
        fields: expect.objectContaining({
          'event.dataset': 'mish.flags',
          'error.message': expect.stringMatching(/timed? ?out/i),
        }),
        message: 'feature flags unavailable, using the defaults',
      },
    ]);
  }, 5_000);

  // W13: code outside React (the shell's RUM kill switch) reads the same value as useFlag.
  it('flagValue reads the loaded value outside React; before initWebFlags it is the default', async () => {
    expect(flagValue('rum', 'plain')).toBe(true);
    await initWebFlags({ fetch: json({ rum: false }), logger: capture().logger, domain: 'plain' });
    expect(flagValue('rum', 'plain')).toBe(false);
  });
});
