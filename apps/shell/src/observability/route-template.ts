import { use, useLayoutEffect } from 'react';
import { UNSAFE_RouteContext } from 'react-router';
import type { RumRoute } from '@mish/rum';

/** RUM route of a page nobody matched (shell 404, a remote's `*` route): never the typed path (FE-07). */
export const UNMATCHED = '/unmatched';

/** One element of react-router's matched route chain (only `route.path` is read). */
export interface RouteMatchLike {
  route: { path?: string | undefined };
}

/**
 * The route template of a matched route chain: the shell's route and the remote's routes under it joined
 * (`/models/*` + `:modelId` → `/models/:modelId`), never `location.pathname`. A leaf that is a splat (the shell's
 * 404, a remote's `<Route path="*">`, a remote's mount point still loading) is {@link UNMATCHED}: what the user typed
 * there is free text.
 */
export function templateOf(matches: readonly RouteMatchLike[]): string {
  const segments: string[] = [];
  for (const [index, { route }] of matches.entries()) {
    if (route.path === undefined) continue; // index or layout route: adds no segment
    if (index === matches.length - 1 && route.path.endsWith('*')) return UNMATCHED;
    const own = route.path.replace(/\/?\*$/, '').replace(/^\/+|\/+$/g, '');
    if (own !== '') segments.push(own);
  }
  return `/${segments.join('/')}`;
}

/**
 * The template a remote's mount point stands for while its code loads: the chain with the leaf splat dropped
 * (`/models/*` → `/models`). Never a 404: only a loading placeholder publishes it, and only provisionally.
 */
export function mountTemplateOf(matches: readonly RouteMatchLike[]): string {
  const last = matches.at(-1);
  if (last?.route.path === undefined || !last.route.path.endsWith('*')) return templateOf(matches);
  return templateOf([...matches.slice(0, -1), { route: { path: last.route.path.replace(/\/?\*$/, '') } }]);
}

let current: RumRoute = { route: UNMATCHED, remote: 'shell' };
/** A real page has published its template, or the wait ran out (DEVCR-V5 MAJOR 1). */
let settled = false;
const held: (() => void)[] = [];
/** At most this many events wait for the first page (web-vitals sends each metric once per page load). */
export const MAX_HELD = 20;

/** The route of the page that loaded (the first one that settled): where load metrics belong (DEVCR-V5 MINOR 2). */
let loaded: RumRoute | undefined;
/** Set while a load metric is queued: the collector reads the route synchronously, so it gets this one. */
let pinned: RumRoute | undefined;

/** What RUM attaches to an event now (`currentRoute` of startRum). */
export const currentRumRoute = (): RumRoute => pinned ?? current;

/** Metrics of the page load itself; web-vitals may report LCP only after the click that navigated away. */
const LOAD_METRICS = new Set(['TTFB', 'FCP', 'LCP']);

/**
 * Queues a web-vital (once the route is known): a load metric under the page that loaded, anything else (INP, CLS:
 * the page's whole life) under the current page.
 */
export function enqueueVital(name: string, enqueue: () => void): void {
  whenRouteKnown(() => {
    pinned = LOAD_METRICS.has(name) ? loaded : undefined;
    try {
      enqueue();
    } finally {
      pinned = undefined;
    }
  });
}

/**
 * Runs `enqueue` now if the route is known, otherwise once the first real page publishes its template (TTFB and FCP
 * come before a remote's page renders, and must not land under the placeholder's route or `/unmatched`).
 */
export function whenRouteKnown(enqueue: () => void): void {
  if (settled) enqueue();
  else if (held.length < MAX_HELD) held.push(enqueue);
}

/** Stops waiting: held events go with the route published so far (the remote's mount point at worst). */
export function settleRumRoute(): void {
  settled = true;
  loaded ??= current;
  for (const enqueue of held.splice(0)) enqueue();
}

/**
 * Publishes the template of the page being shown. Called by ShellPage, which every shell page and every remote page
 * renders inside its matched route, so the chain includes the remote's own routes (same react-router singleton). A
 * loading placeholder publishes its mount point provisionally; a real page publishes its template and releases the
 * events held until then. A page shown at a remote's mount point instead of the remote (the remote failed to load,
 * DEVCR-V5 MINOR 3) publishes the mount point, not `/unmatched`.
 */
export function useRumRoute(remote: string, placeholder: boolean, atMountPoint = false): void {
  const { matches } = use(UNSAFE_RouteContext);
  const route = placeholder || atMountPoint ? mountTemplateOf(matches) : templateOf(matches);
  useLayoutEffect(() => publishRumRoute({ route, remote }, !placeholder), [route, remote, placeholder]);
}

/** Sets the route RUM attaches; `final` = a real page (releases the held events). */
export function publishRumRoute(route: RumRoute, final: boolean): void {
  current = route;
  if (final) settleRumRoute();
}
