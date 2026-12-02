import { OpenFeature, TypedInMemoryProvider, type Client } from '@openfeature/web-sdk';
import { useCallback, useSyncExternalStore } from 'react';
import { WEB_FLAGS, webFlagDefaults, type WebFlagName, type WebFlagValues } from './web-flags.js';
import { unknownFlagHook, type FlagLogger } from './unknown-flag-hook.js';

/** OpenFeature domain of the app's flags in the browser (the SDK keeps one API per page, shared by shell and remotes). */
export const WEB_FLAGS_DOMAIN = 'mish';

/** The client initWebFlags configured (with the unknown-flag hook), per domain; getClient would return a bare one. */
const clients = new Map<string, Client>();
/** useFlag subscribers per domain, told when initWebFlags has configured that domain. */
const listeners = new Map<string, Set<() => void>>();
const clientOf = (domain: string): Client => clients.get(domain) ?? OpenFeature.getClient(domain);

const consoleLogger: FlagLogger = { warn: (fields, message) => console.warn(message, fields) };

export interface WebFlagsOptions {
  /** Default '/api/flags' (docs/api/flags.yaml). */
  readonly url?: string;
  readonly fetch?: typeof fetch;
  readonly logger?: FlagLogger;
  readonly domain?: string;
  /** Give up after this many milliseconds and use the defaults (default 3000): a hung /api/flags must not block. */
  readonly timeoutMs?: number;
}

export const WEB_FLAGS_TIMEOUT_MS = 3_000;

/** Known web flags with a boolean value; anything else keeps its default (a newer server may know more flags). */
function readValues(body: unknown): WebFlagValues {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw new TypeError('flags body is not an object');
  const values: Record<string, boolean> = { ...webFlagDefaults() };
  for (const name of Object.keys(values)) {
    const value = (body as Record<string, unknown>)[name];
    if (typeof value === 'boolean') values[name] = value;
  }
  return values as WebFlagValues;
}

/**
 * Loads the flag values from the app (R22: one truth) into the OpenFeature web SDK. Never throws: if the request
 * fails or takes longer than `timeoutMs` (3 s), the typed defaults apply and one warning is logged. Call once at
 * shell start (W13), no need to await it before the first render: until it resolves, useFlag returns the defaults
 * and re-renders when the values arrive.
 */
export async function initWebFlags(options: WebFlagsOptions = {}): Promise<void> {
  const logger = options.logger ?? consoleLogger;
  const domain = options.domain ?? WEB_FLAGS_DOMAIN;
  let values: WebFlagValues;
  try {
    // The answer is the same for everyone (flags.yaml): no cookies, no token.
    const timeoutMs = options.timeoutMs ?? WEB_FLAGS_TIMEOUT_MS;
    const signal = AbortSignal.timeout(timeoutMs);
    // Raced as well, so the timeout holds even for a fetch that ignores the signal.
    const timedOut = new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(new Error(`timed out after ${timeoutMs} ms`)), { once: true }),
    );
    const res = await Promise.race([
      (options.fetch ?? fetch)(options.url ?? '/api/flags', { credentials: 'omit', signal }),
      timedOut,
    ]);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    values = readValues(await res.json());
  } catch (error) {
    logger.warn(
      { 'event.dataset': 'mish.flags', 'error.message': error instanceof Error ? error.message : String(error) },
      'feature flags unavailable, using the defaults',
    );
    values = webFlagDefaults();
  }
  const provider = new TypedInMemoryProvider(
    Object.fromEntries(
      Object.entries(values).map(([name, value]) => [
        name,
        {
          variants: { on: true, off: false },
          defaultVariant: value ? ('on' as const) : ('off' as const),
          disabled: false,
        },
      ]),
    ),
  );
  await OpenFeature.setProviderAndWait(domain, provider);
  const client = OpenFeature.getClient(domain);
  client.addHooks(unknownFlagHook(logger));
  clients.set(domain, client);
  // F2: components that rendered before the values arrived re-read them now.
  for (const listener of listeners.get(domain) ?? []) listener();
}

/**
 * Default of a known web flag; false for any other name (OpenFeature then logs the warning). A server-only flag is never
 * served to the browser, so its value here is always false.
 */
const defaultOf = (name: string): boolean =>
  (WEB_FLAGS as Record<string, { default: boolean } | undefined>)[name]?.default ?? false;

/**
 * The current value of a boolean flag for code outside React (the shell's RUM kill switch, W13): the loaded value once
 * initWebFlags has finished, the typed default before.
 */
export function flagValue(name: WebFlagName, domain: string = WEB_FLAGS_DOMAIN): boolean {
  return clientOf(domain).getBooleanValue(name, defaultOf(name));
}

/**
 * The value of a boolean flag; re-renders when initWebFlags has loaded the values (also when it finishes after the
 * first render). An unknown name returns false
 * and logs a warning (OpenFeature returns the default).
 */
export function useFlag(name: WebFlagName, domain: string = WEB_FLAGS_DOMAIN): boolean {
  const fallback = defaultOf(name);
  const subscribe = useCallback(
    (onChange: () => void) => {
      // Told by initWebFlags when this domain is configured. A client's own handlers would not do: the client that
      // exists at the first render is not the one initWebFlags configures later (DEVCR-V4 F2). The store lives in
      // this module, so shell and remotes must share @mish/flags as one Module Federation singleton (W13).
      const own = listeners.get(domain) ?? new Set<() => void>();
      listeners.set(domain, own);
      own.add(onChange);
      return () => {
        own.delete(onChange);
      };
    },
    [domain],
  );
  return useSyncExternalStore(subscribe, () => clientOf(domain).getBooleanValue(name, fallback));
}
