// An image of a chapter stored by id, for the reader and the student preview (R58, CH-033): the place is reserved from
// `width` and `height` (no layout shift), the file is fetched with the token only when it comes near the screen
// (IntersectionObserver), at most four at a time (imageQueue.ts), shown as a `blob:` URL that is revoked when it
// leaves. One that cannot load says so instead of leaving a hole.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ImageByIdProps } from '@mish/content/react';
import { useTranslation } from '@mish/i18n';
import { OriginLine } from '@mish/remote-kit/origin-line';
import type { WorkCredit } from '@mish/content';
import { loadImageBlob } from './imageQueue';

/** How far below the screen an image starts loading: about one screen of scrolling ahead. */
const LOOK_AHEAD = '600px 0px';

type State = { status: 'waiting' } | { status: 'ready'; url: string } | { status: 'failed' };

export function ChapterImageById({ imageId, className, width, height, alt }: ImageByIdProps) {
  const { t } = useTranslation('chapters');
  const spotRef = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  const [state, setState] = useState<State>({ status: 'waiting' });

  useEffect(() => {
    const element = spotRef.current;
    if (near || !element) return;
    const observer = new IntersectionObserver(
      (entries) => entries.some((entry) => entry.isIntersecting) && setNear(true),
      { rootMargin: LOOK_AHEAD },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [near]);

  useEffect(() => {
    if (!near) return;
    const controller = new AbortController();
    let url: string | undefined;
    loadImageBlob(imageId, controller.signal).then(
      (blob) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setState({ status: 'ready', url });
      },
      (error: unknown) => {
        // Not loadable (no access any more, network, unmounted): said in words, never an empty gap.
        if (!controller.signal.aborted) {
          console.warn('[chapters] an image cannot be loaded', (error as Error)?.name);
          setState({ status: 'failed' });
        }
      },
    );
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [near, imageId]);

  if (state.status === 'ready')
    return <img className={className} src={state.url} width={width} height={height} alt={alt} decoding="async" />;
  if (state.status === 'failed') return <span>{t('reader.imageFailed')}</span>;
  // The reserved place: the picture's own ratio, up to its own width, so the page does not jump when it arrives.
  const style =
    width && height
      ? { aspectRatio: `${width} / ${height}`, inlineSize: '100%', maxInlineSize: `${width}px` }
      : undefined;
  return (
    <span
      ref={spotRef}
      role="img"
      aria-label={alt}
      aria-busy={near}
      data-image-id={imageId}
      className={className}
      style={{ display: 'block', backgroundColor: 'var(--mish-color-surface-sunken)', ...style }}
    />
  );
}

/** For ContentView's `renderImage`. */
export const renderChapterImage = (props: ImageByIdProps): ReactNode => (
  <ChapterImageById key={props.imageId} {...props} />
);
/** For ContentView's `renderImageCredit` (CH-069). */
export const renderImageCredit = (credit: WorkCredit): ReactNode => <OriginLine origin={credit} />;
