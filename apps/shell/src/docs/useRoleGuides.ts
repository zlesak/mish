// Role guides through the API (M2-14a, docs/api/docs.yaml): guides for some roles only are not static files of the
// shell; the server sends a signed-in user exactly the ones their roles allow (documentation.read), a guide of
// another role is 404 like an unknown one. Anonymous visitors never call the API (it would answer 401): they only
// have the public guides. Images of a role guide come with the token and are shown as `blob:` URLs.
import { useEffect, useState } from 'react';
import { isApiError } from '@mish/api-client';
import { getDocsGuide, getGetDocsImageUrl, listDocsGuides } from '@mish/api-client/docs';
import { authFetch, useAuth } from '@mish/auth';
import type { ContentBlock } from '@mish/content';
import { ROLE_IMAGE_BASE, type DocsEntry, type DocsGuide } from './guide';
import type { Loaded } from './useDocsJson';

/** One async load keyed by `key` (null = nothing to load: ready with `empty`). */
function useLoad<T>(
  key: string | null,
  load: (signal: AbortSignal) => Promise<Loaded<T>>,
  empty: Loaded<T>,
): Loaded<T> {
  const [state, setState] = useState<{ key: string | null; result: Loaded<T> }>({ key, result: { status: 'loading' } });
  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    load(controller.signal)
      .catch((): Loaded<T> => ({ status: 'failed' }))
      .then((result) => {
        if (!controller.signal.aborted) setState({ key, result });
      });
    return () => controller.abort();
    // `load` is a fresh closure per render; the key says what is loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (key === null) return empty;
  return state.key === key ? state.result : { status: 'loading' };
}

const notFound = (error: unknown) => isApiError(error) && (error.status === 404 || error.status === 401);

/** The role guides the signed-in user may read (the server filters); none for an anonymous visitor. */
export function useRoleEntries(): Loaded<DocsEntry[]> {
  const { user } = useAuth();
  return useLoad<DocsEntry[]>(
    user ? `entries:${user.id}:${user.roles.join(',')}` : null,
    async (signal) => ({ status: 'ready', data: (await listDocsGuides({ signal })) as DocsEntry[] }),
    { status: 'ready', data: [] },
  );
}

/** One role guide; 404 (another role, unknown, planned) is "missing", as DOC-007 says. `null` = not a role guide. */
export function useRoleGuide(id: string | null): Loaded<DocsGuide> {
  const { user } = useAuth();
  return useLoad<DocsGuide>(
    user && id ? `guide:${id}:${user.id}` : null,
    async (signal) => {
      try {
        return { status: 'ready', data: (await getDocsGuide(id!, { signal })) as DocsGuide };
      } catch (error) {
        return notFound(error) ? { status: 'missing' } : { status: 'failed' };
      }
    },
    { status: 'missing' },
  );
}

/** A number per loaded guide object: a guide loaded again (e.g. after a sign-out and in) gets fresh blob URLs. */
const loads = new WeakMap<DocsGuide, number>();
let loadCount = 0;
const loadOf = (guide: DocsGuide) => {
  if (!loads.has(guide)) loads.set(guide, ++loadCount);
  return loads.get(guide)!;
};

export interface GuideWithImages {
  readonly blocks: ContentBlock[];
  /** The `blob:` URLs made for this guide: the only images ContentView may show. */
  readonly allowed: ReadonlySet<string>;
}

/**
 * The guide's blocks with every API image replaced by a `blob:` URL fetched with the token. An image that does not
 * load stays out (ContentView skips a block whose URL is not allowed). The URLs are revoked when the guide changes.
 */
export function useGuideImages(guide: DocsGuide | null): Loaded<GuideWithImages> {
  const result = useLoad<GuideWithImages>(
    guide ? `images:${guide.id}:${loadOf(guide)}` : null,
    async (signal) => {
      const urls = new Map<string, string>();
      const files = new Set(
        guide!.blocks.flatMap((block) => {
          const url = (block.data as { file?: { url?: unknown } }).file?.url;
          return block.type === 'image' && typeof url === 'string' && url.startsWith(ROLE_IMAGE_BASE)
            ? [url.slice(ROLE_IMAGE_BASE.length)]
            : [];
        }),
      );
      await Promise.all(
        [...files].map(async (file) => {
          const response = await authFetch(getGetDocsImageUrl(file), { signal });
          if (response.ok) urls.set(`${ROLE_IMAGE_BASE}${file}`, URL.createObjectURL(await response.blob()));
        }),
      );
      const blocks = guide!.blocks.map((block) => {
        const data = block.data as { file?: { url?: string } };
        const blob = data.file?.url ? urls.get(data.file.url) : undefined;
        return (blob ? { ...block, data: { ...data, file: { ...data.file, url: blob } } } : block) as ContentBlock;
      });
      return { status: 'ready', data: { blocks, allowed: new Set(urls.values()) } };
    },
    { status: 'missing' },
  );
  const allowed = result.status === 'ready' ? result.data.allowed : null;
  useEffect(() => () => allowed?.forEach((url) => URL.revokeObjectURL(url)), [allowed]);
  return result;
}
