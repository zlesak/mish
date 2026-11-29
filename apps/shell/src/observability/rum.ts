import { flagValue } from '@mish/flags/web';
import { isRelease, observeWebVitals, startRum, type Rum, type RumOptions } from '@mish/rum';
import { currentRumRoute, enqueueVital, settleRumRoute, whenRouteKnown } from './route-template';

let rum: Rum | undefined;
/** Boundary errors from before RUM runs (release.json not read yet), a few at most (DEVCR-V5 NIT 5). */
const early: unknown[] = [];
const MAX_EARLY_ERRORS = 5;
/** How long events wait for the first page's template (a remote's code is loading). */
export const ROUTE_WAIT_MS = 10_000;

/**
 * The release this page was loaded from: `release.json` at the root of the release (tools/mf-config, MF-04), the one
 * file that knows the version (the apps are built before the version is chosen). `no-cache` at nginx.
 */
async function loadRelease(fetchImpl: typeof fetch): Promise<string | undefined> {
  try {
    const res = await fetchImpl('/release.json', { credentials: 'omit', cache: 'no-cache' });
    if (!res.ok) return undefined;
    const body: unknown = await res.json();
    const version = typeof body === 'object' && body !== null ? (body as { version?: unknown }).version : undefined;
    return typeof version === 'string' && isRelease(version) ? version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * RUM of the shell (FE-07, VO-05, R23): web-vitals and browser errors of every route, with the route template from
 * the router (never the path) and the `rum` feature flag as the kill switch, read before every send. Started once at
 * start-up, after the release version is known (web-vitals reads buffered entries, so LCP and FCP are not lost).
 * Without a valid version (a dev server has no release.json) nothing starts: the server would refuse the events.
 */
export async function startShellRum(
  options: { fetch?: typeof fetch } & Partial<Pick<RumOptions, 'send' | 'observeVitals'>> = {},
): Promise<Rum | undefined> {
  const release = await loadRelease(options.fetch ?? fetch);
  if (release === undefined) {
    console.warn('RUM off: no release version (release.json)');
    return undefined;
  }
  // Events wait for the first page's template (DEVCR-V5 MAJOR 1), at most ROUTE_WAIT_MS, and never past the page
  // being hidden: these listeners are added before the collector's own, so held events are queued before it flushes.
  const settleOnHide = () => {
    if (document.visibilityState === 'hidden') settleRumRoute();
  };
  window.addEventListener('pagehide', settleRumRoute);
  document.addEventListener('visibilitychange', settleOnHide);
  setTimeout(settleRumRoute, ROUTE_WAIT_MS);
  const observe = options.observeVitals ?? observeWebVitals;
  rum = startRum({
    release,
    currentRoute: currentRumRoute,
    enabled: () => flagValue('rum'),
    observeVitals: (report) => observe((metric) => enqueueVital(metric.name, () => report(metric))),
    ...(options.send ? { send: options.send } : {}),
  });
  const started = rum;
  for (const error of early.splice(0)) whenRouteKnown(() => started.reportError(error));
  return rum;
}

/** For error boundaries (VO-03, MF-06): the error goes to RUM as `boundary`; before RUM runs, it waits (a few). */
export function reportBoundaryError(error: unknown): void {
  if (rum) rum.reportError(error);
  else if (early.length < MAX_EARLY_ERRORS) early.push(error);
}
