// Chapter images by id (ADR 0007 R58, V11-5): `getChapterImage` needs the Authorization header, so an <img> cannot
// load it by URL. This hook fetches each image of a document with the token and hands out `blob:` URLs (the CSP
// allows `img-src blob:`), the same pattern as the role guides' images (shell useRoleGuides). Minimal on purpose:
// V11-6 polishes loading states and the editor's own upload.
import { useEffect, useMemo, useState } from 'react';
import { getGetChapterImageUrl } from '@mish/api-client/chapters';
import { authFetch } from '@mish/auth';
import { isAllowedImageUrl, type ChapterContent, type ContentBlock } from '@mish/content';

export interface ChapterImages {
  /** imageId → `blob:` URL of the images loaded so far (one that failed to load is missing). */
  readonly urls: ReadonlyMap<string, string>;
  /** Every image of the document has been tried (loaded or failed). */
  readonly ready: boolean;
  /** For ContentView: the blob URLs made here, or a data URL that passes the reader's own check. */
  readonly isImageAllowed: (url: string) => boolean;
}

const imageIdsOf = (blocks: readonly ContentBlock[]): string[] => [
  ...new Set(blocks.flatMap((b) => (b.type === 'image' && 'imageId' in b.data.file ? [b.data.file.imageId] : []))),
];

/** Loads the images of `content` that are stored by id; the URLs are revoked when the set changes or on unmount. */
export function useChapterImages(content: ChapterContent | null | undefined): ChapterImages {
  const ids = imageIdsOf(content?.blocks ?? []);
  const key = ids.join(',');
  const [state, setState] = useState<{ key: string; urls: Map<string, string> }>(() => ({ key: '', urls: new Map() }));

  useEffect(() => {
    if (key === '') return;
    const controller = new AbortController();
    const made = new Map<string, string>();
    void Promise.all(
      key.split(',').map(async (id) => {
        try {
          // authFetch, not the generated getChapterImage: its fetcher reads a non-JSON body as text, not as a Blob.
          const response = await authFetch(getGetChapterImageUrl(id), { signal: controller.signal });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const blob = await response.blob();
          if (!controller.signal.aborted) made.set(id, URL.createObjectURL(blob));
        } catch (error) {
          // Not loadable (no access any more, network, unmounted): the block is skipped like any image not allowed.
          if (!controller.signal.aborted) console.warn('[chapters] an image cannot be loaded', (error as Error)?.name);
        }
      }),
    ).then(() => {
      if (!controller.signal.aborted) setState({ key, urls: made });
    });
    return () => {
      controller.abort();
      made.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [key]);

  const urls = state.key === key ? state.urls : EMPTY;
  return useMemo(() => {
    const allowed = new Set(urls.values());
    return {
      urls,
      ready: key === '' || state.key === key,
      isImageAllowed: (url: string) => allowed.has(url) || isAllowedImageUrl(url),
    };
  }, [urls, key, state.key]);
}

const EMPTY: ReadonlyMap<string, string> = new Map();

/** The blocks with every loaded image by id shown through its `blob:` URL (for ContentView, which renders URLs). */
export function withImageUrls<T extends ContentBlock>(blocks: readonly T[], urls: ReadonlyMap<string, string>): T[] {
  if (urls.size === 0) return [...blocks];
  return blocks.map((b) => {
    if (b.type !== 'image' || !('imageId' in b.data.file)) return b;
    const url = urls.get(b.data.file.imageId);
    return url === undefined ? b : ({ ...b, data: { ...b.data, file: { url } } } as T);
  });
}
