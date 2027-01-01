import { useEffect, useRef, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { PAGE_TITLE_ID, type PageStateKind } from '@mish/ui/page';
import { ErrorLayout } from '@mish/remote-kit/error-layout';
import { ShellPage } from '../layout/ShellPage';
import actions from '../layout/actions.module.css';

export interface ErrorViewProps {
  kind: PageStateKind;
  /** The h1 and document title. */
  title: string;
  text: ReactNode;
  hint?: ReactNode;
  /** The failed request, for the code of the fault. */
  error?: unknown;
  /** The code of a fault the application reported itself. */
  code?: string | undefined;
  /** Shown at a remote's mount point instead of the remote (RUM route = the mount point). */
  atMountPoint?: boolean;
  /** See ShellPage. */
  saysSignInOutage?: boolean;
  children?: ReactNode;
}

/**
 * #667: an error page puts the focus on its heading, however it was reached; never out of an open dialog, and not on a
 * step to a fragment of the page already shown (the skip link).
 */
function useHeadingFocus() {
  const { key, pathname, hash } = useLocation();
  const shownRef = useRef<string | null>(null);
  useEffect(() => {
    const within = hash !== '' && shownRef.current === pathname;
    shownRef.current = pathname;
    if (within || document.activeElement?.closest('[role="dialog"], [role="alertdialog"]')) return;
    document.getElementById(PAGE_TITLE_ID)?.focus({ preventScroll: true });
  }, [key, pathname, hash]);
}

/** The shell's whole-page state (#667, #993): the card of @mish/ui inside the shell's template (one h1, header, footer). */
export function ErrorView({
  kind,
  title,
  text,
  hint,
  error,
  code,
  atMountPoint,
  saysSignInOutage,
  children,
}: ErrorViewProps) {
  // After the page's own focus request (a child's effect runs first), so the heading has the last word.
  useHeadingFocus();
  return (
    <ShellPage
      title={title}
      atMountPoint={atMountPoint}
      saysSignInOutage={saysSignInOutage}
      sceneContent={(heading) => (
        <ErrorLayout kind={kind} heading={heading} text={text} actions={children} error={error} code={code}>
          {hint ? <p className={actions.hint}>{hint}</p> : null}
        </ErrorLayout>
      )}
    />
  );
}
