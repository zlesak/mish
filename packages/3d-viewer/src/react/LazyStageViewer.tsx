import { createElement, lazy, Suspense, useEffect, useState, type ComponentType } from 'react';
import { reportLoadFailure } from './reportFailure';
import type { StageViewerProps } from './StageViewer';
// With the viewer's own styles: a stylesheet of its own would be one more entry in every remoteEntry that lists chunks.
import './StageViewer.module.css';

// The stage of the landing page is loaded when a host renders it: a route with a scene does not download it. A chunk that
// does not load ends like any other failure of the stage: `onError`, the host keeps its poster. It is asked for again,
// once, by the next stage the page mounts (#879): `React.lazy` would keep the failure for good.
const lazyStage = () =>
  lazy(() =>
    import('../onDemand').then(
      (module) => ({ default: module.StageViewer }),
      (error: unknown): { default: ComponentType<StageViewerProps> } => {
        reportLoadFailure(error);
        Stage = lazyStage();
        return { default: ({ onError }) => <Unloaded error={error} onError={onError} /> };
      },
    ),
  );
let Stage = lazyStage();

function Unloaded({ error, onError }: { error: unknown; onError: StageViewerProps['onError'] }) {
  useEffect(() => onError?.(error), [error, onError]);
  return null;
}

/** {@link StageViewer} of `./StageViewer`, which documents the props. Draws nothing until its code has come. */
export function StageViewer(props: StageViewerProps) {
  // The one of its mount, so a stage that failed does not ask again by itself.
  const [Current] = useState(() => Stage);
  return <Suspense fallback={null}>{createElement(Current, props)}</Suspense>;
}
