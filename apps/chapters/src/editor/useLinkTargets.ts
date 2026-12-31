// Does the target of an internal link exist? (CH-035, R59) The editor asks the API once per distinct target (the
// summaries every teacher may read, `404` = nothing the teacher can open), keeps the answer for a minute, and gives
// Kontrola the set of targets that are missing. A target that is still being looked up, or whose lookup failed for
// another reason (network, 5xx), is not judged: no false "missing" while offline.
import { useEffect, useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { isApiError } from '@mish/api-client';
import { getChapterSummary } from '@mish/api-client/chapters';
import { getModelSummary } from '@mish/api-client/models';
import { getQuizSummary } from '@mish/api-client/quizzes';
import { internalLinks, targetKey, type ChapterContent, type InternalTarget } from '@mish/content';

/** More distinct targets than this are not looked up (a chapter does not have hundreds; a pasted page might). */
export const MAX_TARGET_LOOKUPS = 25;

const lookup = {
  chapter: getChapterSummary,
  model: getModelSummary,
  quiz: getQuizSummary,
} as const;

/** The distinct internal targets of a document, in order of appearance, at most MAX_TARGET_LOOKUPS. */
export function distinctTargets(content: ChapterContent | null): InternalTarget[] {
  if (!content) return [];
  const seen = new Map<string, InternalTarget>();
  for (const { kind, id } of internalLinks(content)) seen.set(targetKey({ kind, id }), { kind, id });
  return [...seen.values()].slice(0, MAX_TARGET_LOOKUPS);
}

/** A lookup still unanswered after this long (a request that hangs, offline) is no longer waited for. */
export const LOOKUP_WAIT_MS = 10_000;

/**
 * `missing`: the `targetKey`s of the internal link targets of `content` that the API says do not exist. `pending`: some
 * are still being looked up; never again after {@link LOOKUP_WAIT_MS} from the start.
 */
export function useMissingTargets(content: ChapterContent | null): { missing: ReadonlySet<string>; pending: boolean } {
  const targets = useMemo(() => distinctTargets(content), [content]);
  const answers = useQueries({
    queries: targets.map((target) => ({
      queryKey: ['link-target', target.kind, target.id],
      queryFn: () => lookup[target.kind](target.id),
      retry: false,
      staleTime: 60_000,
    })),
  });
  // A stable set while the answers do not change, so Kontrola does not recompute on every render.
  const key = answers
    .map((a, i) => (isApiError(a.error) && a.error.status === 404 ? targetKey(targets[i]!) : ''))
    .join('|');
  const missing = useMemo(() => new Set(key.split('|').filter(Boolean)), [key]);
  const [waitedEnough, setWaitedEnough] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaitedEnough(true), LOOKUP_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  // A failed lookup is answered: `isPending` is only "no answer yet".
  return { missing, pending: !waitedEnough && answers.some((a) => a.isPending) };
}
