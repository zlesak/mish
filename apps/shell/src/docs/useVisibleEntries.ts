import { useAuth } from '@mish/auth';
import { DOCS_BASE, docsAreas, visibleEntries, type DocsEntry } from './guide';
import { useDocsJson, type Loaded } from './useDocsJson';
import { useRoleEntries } from './useRoleGuides';

/**
 * The topics a user sees: the public manifest (static, `/docs/index.json`, for everyone) merged with the role guides
 * the API sends the signed-in user (M2-14a), filtered by the DOC rules once more, grouped by area in manifest order.
 * When only the role part fails, the public guides still show (`roleFailed`).
 */
export function useVisibleEntries(): Loaded<{ all: DocsEntry[]; visible: DocsEntry[]; roleFailed: boolean }> {
  const { user } = useAuth();
  const manifest = useDocsJson<DocsEntry[]>(`${DOCS_BASE}/index.json`);
  const roleEntries = useRoleEntries();
  if (manifest.status !== 'ready') return manifest;
  if (roleEntries.status === 'loading') return roleEntries;
  const fromApi = roleEntries.status === 'ready' ? roleEntries.data : [];
  const area = (entry: DocsEntry) => docsAreas.indexOf(entry.area);
  const all = [...manifest.data, ...fromApi]
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => area(a.entry) - area(b.entry) || a.index - b.index)
    .map(({ entry }) => entry);
  return {
    status: 'ready',
    data: { all, visible: visibleEntries(all, user?.roles ?? []), roleFailed: roleEntries.status !== 'ready' },
  };
}
