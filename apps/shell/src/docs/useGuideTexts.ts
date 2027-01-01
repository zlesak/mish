import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { useAuth } from '@mish/auth';
import { DOCS_BASE, mayRead, type DocsEntry, type DocsGuide } from './guide';
import { guideSections, type GuideSection } from './search';
import { docsFileQuery } from './useDocsJson';
import { roleGuideQuery } from './useRoleGuides';

const parsed = new WeakMap<DocsGuide, GuideSection[]>();
function sectionsOf(guide: DocsGuide): GuideSection[] {
  const known = parsed.get(guide) ?? guideSections(guide.blocks);
  parsed.set(guide, known);
  return known;
}

/**
 * The texts of the guides in `entries` for the search, asked only while `searching`: public ones are static files, role
 * ones come from the API, each the same request (and cache) as its page. Pictures are not loaded.
 */
export function useGuideTexts(entries: readonly DocsEntry[], searching: boolean) {
  const { user } = useAuth();
  const results = useQueries({
    queries: entries.map((entry) => ({
      ...((entry.roles ?? []).length === 0
        ? docsFileQuery<DocsGuide>(`${DOCS_BASE}/${entry.id}.json`)
        : roleGuideQuery(entry.id, user)),
      enabled: searching,
      // Not asked again for each letter, nor after the field was emptied.
      staleTime: Infinity,
    })),
  });
  const guides = results.map((result) => (result.isError ? undefined : result.data));
  const texts = useMemo(
    () =>
      new Map(
        entries.flatMap((entry, i) => {
          const guide = guides[i];
          // The same check as on the page of the guide: never the text of a guide of another role.
          if (!guide?.blocks || !mayRead(guide.roles, user?.roles ?? [])) return [];
          return [[entry.id, sectionsOf(guide)] as const];
        }),
      ),
    // A new map only when a guide arrives or the list changes; `sectionsOf` keeps the parsed texts.
    [entries, guides, user],
  );
  const pending = searching && results.some((r) => r.isFetching || r.isPending);
  const failed = searching && !pending ? entries.filter((entry) => !texts.has(entry.id)).length : 0;
  return { texts, pending, failed };
}
