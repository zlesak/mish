import { onCLS, onFCP, onINP, onLCP, onTTFB, type Metric } from 'web-vitals';
import { errorType, FAULT_CODE, isRouteTemplate, rumRemote, scrubMessage } from './privacy.js';

/**
 * RUM collector for the shell (FE-07, VO-05, ADR 0004 R23; wired in by W13). Web-vitals and browser errors are queued
 * per route and sent with navigator.sendBeacon to POST /api/rum (docs/api/rum.yaml): when the page is hidden, when
 * the route changes, or at 10 events. An event carries only the route template, the remote, the release and metric
 * values or the error class with a scrubbed text: no user, no cookies (sendBeacon to the same origin sends cookies
 * by the browser's rules, but the app reads none on this route and the event body never contains them).
 */

export type RumVitalName = 'LCP' | 'INP' | 'CLS' | 'FCP' | 'TTFB';
export type RumErrorSource = 'error' | 'unhandledrejection' | 'boundary';

export type RumEvent =
  | { type: 'vital'; name: RumVitalName; value: number; rating: Metric['rating'] }
  | { type: 'error'; source: RumErrorSource; name: string; message?: string; fault?: string };

type RumErrorEvent = Extract<RumEvent, { type: 'error' }>;

export interface RumRoute {
  /** Router template, e.g. `/chapters/:chapterId` (never location.pathname). */
  readonly route: string;
  /** Who renders the route: `shell` or a Module Federation remote (RUM_REMOTES); anything else is sent as `Other`. */
  readonly remote?: string;
}

export interface RumOptions {
  /** Release version of the frontend (R21). */
  readonly release: string;
  /** The current route template, read when an event is queued. */
  readonly currentRoute: () => RumRoute;
  /** The `rum` feature flag (kill switch); checked before every send. Default: always on. */
  readonly enabled?: () => boolean;
  /** Default '/api/rum'. */
  readonly endpoint?: string;
  /** Default navigator.sendBeacon. */
  readonly send?: (url: string, body: Blob) => boolean;
  /** Default: web-vitals onLCP/onINP/onCLS/onFCP/onTTFB. Tests pass a fake. */
  readonly observeVitals?: (report: (metric: Metric) => void) => void;
}

export interface Rum {
  /**
   * For React error boundaries (VO-03, MF-06): the error is sent with source `boundary`. With `fault`, the code the page
   * shows for it (FAULT_CODE), it is sent at once and also past the page's limit of errors.
   */
  reportError(error: unknown, fault?: string): void;
  /** Sends what is queued now. */
  flush(): void;
  /** Removes the listeners (vitals observers stay until the page unloads, web-vitals has no unsubscribe). */
  stop(): void;
}

const BATCH = 10;
const MAX_ERRORS_PER_PAGE = 20;

/** The default `observeVitals`: web-vitals LCP, INP, CLS, FCP, TTFB (exported so a caller can wrap it, W13). */
export function observeWebVitals(report: (metric: Metric) => void): void {
  onLCP(report);
  onINP(report);
  onCLS(report);
  onFCP(report);
  onTTFB(report);
}

function errorEvent(source: RumErrorSource, error: unknown, fallbackMessage?: string): RumErrorEvent {
  if (error instanceof Error) {
    const name = errorType(error.name);
    const message = scrubMessage(error.message);
    return message === '' ? { type: 'error', source, name } : { type: 'error', source, name, message };
  }
  // A thrown non-Error (a string, a response body, …) may hold anything: only a script error's own text is kept.
  const message = fallbackMessage === undefined ? '' : scrubMessage(fallbackMessage);
  return message === ''
    ? { type: 'error', source, name: 'NonError' }
    : { type: 'error', source, name: 'NonError', message };
}

export function startRum(options: RumOptions): Rum {
  const endpoint = options.endpoint ?? '/api/rum';
  const enabled = options.enabled ?? (() => true);
  const send = options.send ?? ((url: string, body: Blob) => navigator.sendBeacon(url, body));
  let queue: RumEvent[] = [];
  let queuedRoute: RumRoute | undefined;
  let errors = 0;
  let stopped = false;

  const flush = (): void => {
    const events = queue;
    const at = queuedRoute;
    queue = [];
    queuedRoute = undefined;
    if (events.length === 0 || at === undefined || !enabled()) return;
    const template = isRouteTemplate(at.route);
    const remote = template && at.remote !== undefined ? { remote: rumRemote(at.remote) } : {};
    const body = { release: options.release, route: template ? at.route : '/unmatched', ...remote, events };
    send(endpoint, new Blob([JSON.stringify(body)], { type: 'application/json' }));
  };

  const enqueue = (event: RumEvent): void => {
    if (stopped) return;
    const now = options.currentRoute();
    if (queuedRoute !== undefined && (queuedRoute.route !== now.route || queuedRoute.remote !== now.remote)) flush();
    queuedRoute = now;
    queue.push(event);
    if (queue.length >= BATCH) flush();
  };

  const enqueueError = (event: RumErrorEvent, fault?: string): void => {
    const shown = fault !== undefined && FAULT_CODE.test(fault);
    if (!shown && errors >= MAX_ERRORS_PER_PAGE) return;
    errors++;
    enqueue(shown ? { ...event, fault } : event);
    // A person may read the code out while the page stays open.
    if (shown) flush();
  };

  const onError = (e: ErrorEvent): void => enqueueError(errorEvent('error', e.error, e.message));
  const onRejection = (e: PromiseRejectionEvent): void => enqueueError(errorEvent('unhandledrejection', e.reason));
  const onHidden = (): void => {
    if (document.visibilityState === 'hidden') flush();
  };

  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', onHidden);

  (options.observeVitals ?? observeWebVitals)((metric) =>
    enqueue({
      type: 'vital',
      name: metric.name,
      value: Math.round(metric.value * (metric.name === 'CLS' ? 10_000 : 100)) / (metric.name === 'CLS' ? 10_000 : 100),
      rating: metric.rating,
    }),
  );

  return {
    reportError: (error, fault) => enqueueError(errorEvent('boundary', error), fault),
    flush,
    stop: () => {
      stopped = true;
      queue = [];
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onHidden);
    },
  };
}

export { errorType, FAULT_CODE, isRelease, isRouteTemplate, rumRemote, RUM_REMOTES, scrubMessage } from './privacy.js';
