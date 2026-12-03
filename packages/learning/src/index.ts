import { useEffect, useState } from 'react';
import { getAccessToken, useAuth } from '@mish/auth';
import { flagValue, useFlag } from '@mish/flags/web';
import type { LearningCollector } from './collector';

/**
 * @mish/learning (T2, ADR 0008 R78): what a remote imports statically is only this file (the hook and the loader,
 * a few hundred bytes); the collector is a separate chunk fetched the first time the hook runs with
 * `analytics.client` on, for a signed-in student. Bundled into each remote that uses it (chapters, models, quizzes),
 * never into the shell and never an MF shared module (`@mish/mf-config` does not list it), so it adds nothing to
 * the shared JS of any route. One collector per remote bundle and page.
 *
 * The objection (R74, AN-050) is enforced by the server on every batch; the client check against
 * `GET /analytics/me/data` comes with AN-8.
 */
export type { LearningCollector, LearningEvent, VisibleTimer } from './collector';

let loading: Promise<LearningCollector | null> | undefined;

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
      enabled: () => flagValue('analytics.client'),
    });
  })().catch(() => null);
  return loading;
}

/**
 * The page's collector for a hook, or `null`: flag `analytics.client` off (R74), not signed in, not a student (the matrix
 * would refuse the batch), or a teacher or an admin (AN-012: their events are not recorded, so they are not sent
 * either; the server drops them anyway).
 */
export function useLearningCollector(): LearningCollector | null {
  const on = useFlag('analytics.client');
  const { user } = useAuth();
  const student =
    user !== undefined &&
    user.roles.includes('student') &&
    !user.roles.includes('teacher') &&
    !user.roles.includes('admin');
  const [collector, setCollector] = useState<LearningCollector | null>(null);
  const active = on && student;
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

/** Tests: forget the loaded collector. */
export function resetLearningCollector(): void {
  void loading?.then((c) => c?.stop());
  loading = undefined;
}
