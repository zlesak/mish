import { useEffect, useState } from 'react';
import { getAccessToken, useAuth } from '@mish/auth';
import { flagValue, useFlag } from '@mish/flags/web';
import type { LearningCollector } from './collector';
import { LEARNING_PREFERENCES_EVENT, type LearningPreferencesDetail } from './signal';

/**
 * @mish/learning (T2, ADR 0008 R78): what a remote imports statically is only this file (the hook and the loader,
 * a few hundred bytes); the collector is a separate chunk fetched the first time the hook runs with
 * `analytics.client` on, for a signed-in student. Bundled into each remote that uses it (chapters, models, quizzes),
 * never an MF shared module (`@mish/mf-config` does not list it), so it adds nothing to the shared JS of any route. The
 * shell imports only `./signal` (a few dozen bytes, no fetch, no React): this file and the collector never reach it.
 * One collector per remote bundle and page.
 *
 * The objection (R74, AN-050, AN-8) is enforced by the server on every batch; the client respects it too, so nothing is
 * sent in vain: the collector loads only when `GET /api/analytics/me/data` says there is none, and a change announced
 * by the profile (`./signal`) stops or starts it at once, without a reload. An unknown state (the request failed)
 * counts as an objection: nothing is sent, and the next page that needs the collector asks again.
 */
export type { LearningCollector, LearningEvent, VisibleTimer } from './collector';

let loading: Promise<LearningCollector | null> | undefined;

/**
 * The objection of the signed-in learner as this page knows it: null = not known (yet). It is one person's for as long
 * as the page lives: a change of the signed-in person replaces the page (@mish/auth).
 */
let objected: boolean | null = null;
let asking: Promise<void> | undefined;
const watchers = new Set<() => void>();
let listening = false;

function storeObjection(value: boolean | null): void {
  objected = value;
  for (const watch of watchers) watch();
}

/** Listens once per page (per bundle) for the profile's announcement (AN-8). */
function listen(): void {
  if (listening) return;
  listening = true;
  window.addEventListener(LEARNING_PREFERENCES_EVENT, (event) => {
    const objection = (event as CustomEvent<LearningPreferencesDetail>).detail?.objection;
    storeObjection(typeof objection === 'boolean' ? objection : null);
  });
}

/** Asks the server once per page for the signed-in learner's objection (the token's user: the route takes no id). */
function askObjection(): Promise<void> {
  if (objected !== null) return Promise.resolve();
  asking ??= (async () => {
    const token = await getAccessToken();
    const res =
      token === null
        ? null
        : await fetch('/api/analytics/me/data', {
            credentials: 'omit',
            headers: { Authorization: `Bearer ${token}` },
          });
    const body: unknown = res?.ok ? await res.json() : null;
    const objection = (body as { objection?: { objection?: unknown } } | null)?.objection?.objection;
    // A late answer never wins over an announcement made while it was in flight (the profile saved a newer state).
    if (objected === null && typeof objection === 'boolean') storeObjection(objection);
  })()
    // eslint-disable-next-line mish/no-dropped-rejection -- no answer is asked again, and nothing is collected until then
    .catch(() => undefined)
    .finally(() => {
      // Asked again by the next page that needs it when the answer was no answer (fail closed until then).
      if (objected === null) asking = undefined;
    });
  return asking;
}

/** The release this page was loaded from (`release.json`, MF-04); a dev server has none and then nothing starts. */
async function release(): Promise<string | null> {
  const res = await fetch('/release.json', { credentials: 'omit', cache: 'no-cache' });
  const version: unknown = res.ok ? ((await res.json()) as { version?: unknown }).version : undefined;
  return typeof version === 'string' ? version : null;
}

/** Loads the collector once per page (per remote bundle); `null` when it cannot run (no release version). */
export function loadLearningCollector(): Promise<LearningCollector | null> {
  loading ??= (async () => {
    const version = await release();
    if (version === null) return null;
    const { createLearningCollector } = await import('./collector');
    return createLearningCollector({
      release: version,
      getToken: getAccessToken,
      // Read before every send: an objection announced a second ago drops what is queued (AN-050, AN-8).
      enabled: () => flagValue('analytics.client') && objected === false,
    });
    // eslint-disable-next-line mish/no-dropped-rejection -- without the collector nothing is collected; the page is not affected
  })().catch(() => null);
  return loading;
}

/**
 * The page's collector for a hook, or `null`: flag `analytics.client` off (R74), not signed in, not a student (the matrix
 * would refuse the batch), a teacher or an admin (AN-012: their events are not recorded, so they are not sent either;
 * the server drops them anyway), or a learner with an objection or whose objection is not known (AN-050, AN-8).
 */
export function useLearningCollector(): LearningCollector | null {
  const on = useFlag('analytics.client');
  const { user } = useAuth();
  const student =
    user !== undefined &&
    user.roles.includes('student') &&
    !user.roles.includes('teacher') &&
    !user.roles.includes('admin');
  const sub = student ? user.id : null;
  const [collector, setCollector] = useState<LearningCollector | null>(null);
  const [objection, setObjection] = useState<boolean | null>(null);
  useEffect(() => {
    if (!on || sub === null) return;
    let alive = true;
    const sync = (): void => {
      if (alive) setObjection(objected);
    };
    listen();
    watchers.add(sync);
    void askObjection().then(sync);
    return () => {
      alive = false;
      watchers.delete(sync);
    };
  }, [on, sub]);
  const active = on && sub !== null && objection === false;
  useEffect(() => {
    if (!active) return;
    let alive = true;
    void loadLearningCollector().then((c) => {
      if (alive) setCollector(c);
    });
    return () => {
      alive = false;
    };
  }, [active]);
  return active ? collector : null;
}

/** Tests: forget the loaded collector and the objection. */
export function resetLearningCollector(): void {
  void loading?.then((c) => c?.stop());
  loading = undefined;
  objected = null;
  asking = undefined;
}
