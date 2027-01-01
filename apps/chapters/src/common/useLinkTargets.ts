// Does the target of an internal link exist? (CH-035, R59) The editor asks the API once per distinct target (the
// summaries every teacher may read, `404` = nothing the teacher can open), keeps the answer for a minute, and gives
// Kontrola the sets of targets that are missing or drafts. A target that is still being looked up, or whose lookup failed for
// another reason (network, 5xx), is not judged: no false "missing" while offline.
import { useMemo } from 'react';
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

/** The distinct internal targets of a document of all kinds together, in order of appearance. */
function allTargets(content: ChapterContent | null): InternalTarget[] {
  const seen = new Map<string, InternalTarget>();
  for (const { kind, id } of content ? internalLinks(content) : []) seen.set(targetKey({ kind, id }), { kind, id });
  return [...seen.values()];
}

/** Those that are looked up, at most MAX_TARGET_LOOKUPS. */
export const distinctTargets = (content: ChapterContent | null) => allTargets(content).slice(0, MAX_TARGET_LOOKUPS);

/** CH-070: some linked targets are past the cap, which has to be said. */
export const hasUnjudgedTargets = (content: ChapterContent | null) => allTargets(content).length > MAX_TARGET_LOOKUPS;

/** The lookup of one target: what a teacher may read of it. Shared with the link dialog. */
export const targetQuery = ({ kind, id }: InternalTarget) => ({
  queryKey: ['link-target', kind, id],
  queryFn: (): Promise<{ state?: string }> => lookup[kind](id),
  retry: false,
  staleTime: 60_000,
});

/**
 * The `targetKey`s of the internal link targets of `content` that the API says do not exist (CH-035), and of those that
 * are drafts, which students don't see (CH-070). A link of the chapter `ownId` to itself is no draft to its readers.
 */
export function useTargetStates(
  content: ChapterContent | null,
  ownId?: string,
): {
  missing: ReadonlySet<string>;
  draft: ReadonlySet<string>;
} {
  const targets = useMemo(() => distinctTargets(content), [content]);
  const answers = useQueries({ queries: targets.map(targetQuery) });
  // A stable set while the answers do not change, so Kontrola does not recompute on every render.
  const key = answers
    .map((a, i) => {
      if (isApiError(a.error) && a.error.status === 404) return `missing ${targetKey(targets[i]!)}`;
      return a.data?.state === 'draft' ? `draft ${targetKey(targets[i]!)}` : '';
    })
    .join('|');
  return useMemo(() => {
    const of = (state: string) =>
      new Set(key.split('|').flatMap((e) => (e.startsWith(`${state} `) ? [e.slice(state.length + 1)] : [])));
    const draft = of('draft');
    if (ownId) draft.delete(targetKey({ kind: 'chapter', id: ownId }));
    return { missing: of('missing'), draft };
  }, [key, ownId]);
}
