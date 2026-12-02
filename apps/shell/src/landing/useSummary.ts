import { useEffect, useState } from 'react';
import { getPublicSummary, type PublicSummary } from '@mish/api-client/summary';

/** What the counts block knows: still asking, answered with the numbers, or failed (the block is then hidden). */
export type SummaryState =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly summary: PublicSummary };

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

/** The answer must be the three counts; anything else (an HTML fallback page, a changed shape) is a failure. */
function isSummary(value: unknown): value is PublicSummary {
  if (typeof value !== 'object' || value === null) return false;
  const { models, chapters, quizzes } = value as Record<string, unknown>;
  return isCount(models) && isCount(chapters) && isCount(quizzes);
}

/**
 * NAV-008: the public counts of published models, chapters and quizzes (`getPublicSummary`, no token needed). A plain
 * request on mount, not a TanStack query: the server caches the answer for a minute and sends it with
 * `Cache-Control: public, max-age=60`, so a second request costs nothing, and the page needs no query provider (the
 * pre-rendering at build has none). Never throws: any failure is the `error` state.
 */
export function useSummary(): SummaryState {
  const [state, setState] = useState<SummaryState>({ status: 'loading' });
  useEffect(() => {
    const controller = new AbortController();
    getPublicSummary({ signal: controller.signal }).then(
      (summary: unknown) => setState(isSummary(summary) ? { status: 'ready', summary } : { status: 'error' }),
      () => {
        if (!controller.signal.aborted) setState({ status: 'error' });
      },
    );
    return () => controller.abort();
  }, []);
  return state;
}
