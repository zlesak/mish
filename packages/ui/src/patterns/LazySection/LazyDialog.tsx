import type { DialogProps } from '../../primitives/Dialog/Dialog';
import { LazySection, type LazyQuestion } from './LazySection';
import { lazyRetry } from './lazyRetry';

// The dialog's overlay stack (React Aria Modal, focus scope, ~40 kB gzip) is downloaded when a dialog first opens,
// never with the page: the detail and the forms stay within the 270 kB shared row of nfr.md (M2-7 measurement).
const Dialog = lazyRetry(() => import('../../primitives/Dialog/Dialog').then((module) => ({ default: module.Dialog })));

/** `@mish/ui/dialog` loaded on first open; renders nothing while closed. */
export function LazyDialog({ question, ...props }: DialogProps & { question?: LazyQuestion }) {
  const { isOpen, onOpenChange } = props;
  if (!isOpen) return null;
  return (
    <LazySection floating question={question} onClose={onOpenChange && (() => onOpenChange(false))}>
      <Dialog {...props} />
    </LazySection>
  );
}
