import { useAuth } from '@mish/auth';
import type { RetryOutcome } from '@mish/ui/notification';
import { DOCS_BASE, docsAreas, visibleEntries, type DocsEntry } from './guide';
import { useDocsJson, type Retryable } from './useDocsJson';
import { useRoleEntries } from './useRoleGuides';

/** Grouped by area, the order of the source kept inside one. */
function byArea(entries: readonly DocsEntry[]): DocsEntry[] {
  const area = (entry: DocsEntry) => docsAreas.indexOf(entry.area);
  return [...entries].sort((a, b) => area(a) - area(b));
}

/** What an anonymous visitor would see of the entries. */
const publicOnly = (entries: DocsEntry[]) => visibleEntries(byArea(entries), []);

/**
 * The topics a user sees: the public manifest (static, `/docs/index.json`, for everyone) merged with the role guides
 * the API sends the signed-in user (M2-14a), filtered by the DOC rules once more, grouped by area in manifest order.
 * When only the role part fails, the public guides still show (`roleFailed`). `publicEntries` are known from the
 * manifest alone, while the role list has not answered. `retry` asks again for what failed; with the id of a public
 * guide it resolves as soon as the manifest has it, as that page does not wait for the role list.
 */
export function useVisibleEntries(): Retryable<{ all: DocsEntry[]; visible: DocsEntry[]; roleFailed: boolean }> & {
  readonly publicEntries: DocsEntry[];
  readonly retry: (publicId?: string) => Promise<RetryOutcome>;
} {
  const { user } = useAuth();
  const manifest = useDocsJson<DocsEntry[]>(`${DOCS_BASE}/index.json`);
  const roleEntries = useRoleEntries();
  const failed = [manifest, roleEntries].filter((part) => part.status === 'failed' || part.status === 'missing');
  const retry = async (publicId?: string) => {
    const asked = failed.map((part) => part.retry());
    if (failed[0] === manifest) {
      const first = await asked[0]!;
      // Without the manifest the error is back whatever the role list says.
      if (!first.data) return { isError: true };
      if (publicOnly(first.data as DocsEntry[]).some((entry) => entry.id === publicId)) return first;
    }
    return { isError: (await Promise.all(asked)).some((result) => result.isError) };
  };
  const publicEntries = manifest.status === 'ready' ? publicOnly(manifest.data) : [];
  if (manifest.status !== 'ready') return { status: manifest.status, retry, publicEntries };
  if (roleEntries.status === 'loading') return { status: 'loading', retry, publicEntries };
  const fromApi = roleEntries.status === 'ready' ? roleEntries.data : [];
  const all = byArea([...manifest.data, ...fromApi]);
  return {
    status: 'ready',
    retry,
    publicEntries,
    data: { all, visible: visibleEntries(all, user?.roles ?? []), roleFailed: roleEntries.status !== 'ready' },
  };
}
