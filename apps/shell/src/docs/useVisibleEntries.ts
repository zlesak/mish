import { useAuth } from '@mish/auth';
import { DOCS_BASE, visibleEntries, type DocsEntry } from './guide';
import { useDocsJson, type Loaded } from './useDocsJson';

/** The manifest filtered by the signed-in user's roles (DOC rules); the guide files are public static files. */
export function useVisibleEntries(): Loaded<{ all: DocsEntry[]; visible: DocsEntry[] }> {
  const { user } = useAuth();
  const manifest = useDocsJson<DocsEntry[]>(`${DOCS_BASE}/index.json`);
  if (manifest.status !== 'ready') return manifest;
  return { status: 'ready', data: { all: manifest.data, visible: visibleEntries(manifest.data, user?.roles ?? []) } };
}
