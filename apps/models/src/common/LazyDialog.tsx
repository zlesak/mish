import { lazy, Suspense } from 'react';
import type { DialogProps } from '@mish/ui/dialog';

// The dialog's overlay stack (React Aria Modal, focus scope, ~40 kB gzip) is downloaded when a dialog first opens,
// never with the page: the detail and the upload form stay within the 270 kB shared row of nfr.md (M2-7 measurement).
const Dialog = lazy(() => import('@mish/ui/dialog').then((module) => ({ default: module.Dialog })));

/** `@mish/ui/dialog` loaded on first open; renders nothing while closed. */
export function LazyDialog(props: DialogProps) {
  if (!props.isOpen) return null;
  return (
    <Suspense fallback={null}>
      <Dialog {...props} />
    </Suspense>
  );
}
