// Role guides through the API (M2-14a, docs/api/docs.yaml): guides for some roles only are not static files of the
// shell; the server sends a signed-in user exactly the ones their roles allow (documentation.read), a guide of
// another role is 404 like an unknown one. Anonymous visitors never call the API (it would answer 401): they only
// have the public guides. Images of a role guide come with the token and are shown as `blob:` URLs: the query cache
// holds the files, the URLs belong to the page that shows them.
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  getDocsGuide,
  getGetDocsGuideQueryKey,
  getGetDocsImageUrl,
  getListDocsGuidesQueryKey,
  listDocsGuides,
} from '@mish/api-client/docs';
import { authFetch, useAuth } from '@mish/auth';
import type { ContentBlock } from '@mish/content';
import { ROLE_IMAGE_BASE, type DocsEntry, type DocsGuide } from './guide';
import { loaded, onOpen, type Loaded, type Retryable } from './useDocsJson';

/** The role guides the signed-in user may read (the server filters); none for an anonymous visitor. */
export function useRoleEntries(): Retryable<DocsEntry[]> {
  const { user } = useAuth();
  const query = useQuery({
    queryKey: [...getListDocsGuidesQueryKey(), user?.id, user?.roles],
    queryFn: async ({ signal }) => (await listDocsGuides({ signal })) as DocsEntry[],
    enabled: !!user,
    ...onOpen,
  });
  const result = loaded(query);
  return user ? result : { status: 'ready', data: [], retry: result.retry };
}

/** The request for one role guide, for the signed-in user. */
export function roleGuideQuery(id: string | null, user: ReturnType<typeof useAuth>['user']) {
  return {
    queryKey: [...getGetDocsGuideQueryKey(id ?? ''), user?.id, user?.roles],
    queryFn: async ({ signal }: { signal: AbortSignal }) => (await getDocsGuide(id!, { signal })) as DocsGuide,
    ...onOpen,
  };
}

/** One role guide; 404 (another role, unknown, planned) is "missing", as DOC-007 says. `null` = not a role guide. */
export function useRoleGuide(id: string | null): Retryable<DocsGuide> {
  const { user } = useAuth();
  const enabled = !!user && !!id;
  const query = useQuery({ ...roleGuideQuery(id, user), enabled });
  const result = loaded(query);
  return enabled ? result : { status: 'missing', retry: result.retry };
}

/** The image files of a role guide by their API address; one that does not load is left out. */
async function loadImages(urls: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, Blob>> {
  const results = await Promise.allSettled(
    urls.map(async (url) => {
      const response = await authFetch(getGetDocsImageUrl(url.slice(ROLE_IMAGE_BASE.length)), { signal });
      if (!response.ok) throw new Error(`image ${response.status}`);
      return [url, await response.blob()] as const;
    }),
  );
  return new Map(results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : [])));
}

/** `blob:` URLs of `files` for as long as they are shown: made here, revoked when the files change or on leaving. */
function useObjectUrls(files: ReadonlyMap<string, Blob> | undefined) {
  const [made, setMade] = useState<{ files: typeof files; urls: ReadonlyMap<string, string> }>();
  useEffect(() => {
    if (!files) return;
    const urls = new Map([...files].map(([key, blob]) => [key, URL.createObjectURL(blob)]));
    // A URL is a resource to release: made and revoked in one effect, so a re-run of the effects cannot leave a dead one.
    // eslint-disable-next-line react-hooks/set-state-in-effect, @eslint-react/set-state-in-effect
    setMade({ files, urls });
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, [files]);
  // Never the URLs of earlier files: those are revoked right after this render.
  return made && made.files === files ? made.urls : undefined;
}

export interface GuideWithImages {
  readonly blocks: ContentBlock[];
  /** The `blob:` URLs made for this guide: the only images ContentView may show. */
  readonly allowed: ReadonlySet<string>;
}

const roleImage = (block: DocsGuide['blocks'][number]): string | undefined => {
  const url = (block.data as { file?: { url?: unknown } }).file?.url;
  return block.type === 'image' && typeof url === 'string' && url.startsWith(ROLE_IMAGE_BASE) ? url : undefined;
};

/**
 * The guide's blocks with every API image replaced by a `blob:` URL fetched with the token. An image that did not load
 * becomes an image by id (its API address), which the page draws with its alternative text.
 */
export function useGuideImages(guide: DocsGuide | null): Loaded<GuideWithImages> {
  const { user } = useAuth();
  const wanted = [...new Set((guide?.blocks ?? []).flatMap((block) => roleImage(block) ?? []))];
  const query = useQuery({
    queryKey: [ROLE_IMAGE_BASE, guide?.id, user?.id, wanted],
    queryFn: ({ signal }) => loadImages(wanted, signal),
    enabled: guide !== null,
    // The files are not kept after the page is left.
    gcTime: 0,
    ...onOpen,
  });
  const urls = useObjectUrls(query.data);
  const data = useMemo(() => {
    if (!guide || !urls) return undefined;
    const blocks = guide.blocks.map((block) => {
      const url = roleImage(block);
      if (url === undefined) return block as ContentBlock;
      const blob = urls.get(url);
      const file = blob ? { url: blob } : { imageId: url };
      return { ...block, data: { ...block.data, file } } as ContentBlock;
    });
    return { blocks, allowed: new Set(urls.values()) };
  }, [guide, urls]);
  if (!guide) return { status: 'missing' };
  return data ? { status: 'ready', data } : { status: 'loading' };
}
