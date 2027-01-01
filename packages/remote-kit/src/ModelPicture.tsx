// The picture of a model in a list or on the overview (MOD-041), decorative: the name stands beside it.
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { retryPicture } from '@mish/api-client';
import { useDownloadModelPicture } from '@mish/api-client/models';

const UNSEEN = { visibility: 'hidden' } as const;

/** Whether the element has come close to the screen; where that cannot be watched, at once. */
function useNear(ref: RefObject<Element | null>): boolean {
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (near || !ref.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: '200px' },
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [near, ref]);
  return near;
}

/** Shows `blob` in the image under an object URL, released when it is no longer shown. */
function useBlobSource(ref: RefObject<HTMLImageElement | null>, blob: Blob | undefined) {
  useEffect(() => {
    const image = ref.current;
    if (blob === undefined || !image) return;
    const url = URL.createObjectURL(blob);
    image.src = url;
    image.style.visibility = '';
    return () => {
      image.style.visibility = 'hidden';
      image.removeAttribute('src');
      URL.revokeObjectURL(url);
    };
  }, [ref, blob]);
}

/**
 * An `<img>` that is on the page at once and gets its picture when it comes near the screen: the place around it gives
 * its size, so nothing moves. One request per picture however many places show it; a picture never changes under its id.
 * Until then, and when it cannot be had, the image is not seen (the tint of the place around it is).
 */
export function ModelPicture({
  modelId,
  pictureId,
  className,
  fallback,
}: {
  modelId: string;
  pictureId: string;
  className?: string;
  /** Stands in place of a picture that cannot be had or shown; without it the place stays empty. */
  fallback?: ReactNode;
}) {
  const ref = useRef<HTMLImageElement>(null);
  const near = useNear(ref);
  const picture = useDownloadModelPicture(modelId, pictureId, {
    query: { enabled: near, staleTime: Infinity, retry: retryPicture },
  });
  useBlobSource(ref, picture.data);
  const [broken, setBroken] = useState(false);
  if (fallback && (broken || (picture.isError && !picture.data))) return fallback;
  // Unseen until it has its picture: a browser draws a frame around an image with a size and nothing to show.
  return (
    <img
      ref={ref}
      className={className}
      style={UNSEEN}
      alt=""
      width={780}
      height={540}
      onError={() => setBroken(true)}
    />
  );
}
