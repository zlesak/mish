import { useEffect, useRef, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { useTranslation } from '@mish/i18n';
import { PAGE_TITLE_ID } from '@mish/ui/page';
import { ShellPage } from '../layout/ShellPage';
import actions from '../layout/actions.module.css';
import styles from './ErrorView.module.css';

export interface ErrorViewProps {
  /** The h1 and document title. */
  title: string;
  /** HTTP-like code, a small detail under the actions (404, 403, 500); the title says what happened. */
  code?: string;
  text: ReactNode;
  hint?: ReactNode;
  /** Correlation id of the failed request (X-Request-Id = Problem `instance`) for the administrator. */
  correlationId?: string | undefined;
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

/**
 * The one template of the errors (#667): a heading, one sentence, the ways out with the main one first, and the code as
 * a small detail; inside the shell's template (one h1, header, footer, title "MISH – <title>").
 */
export function ErrorView({ title, atMountPoint, saysSignInOutage, children, ...body }: ErrorViewProps) {
  const { code, text, hint, correlationId } = body;
  const { t } = useTranslation('shell');
  // After the page's own focus request (a child's effect runs first), so the heading has the last word.
  useHeadingFocus();
  return (
    <ShellPage title={title} atMountPoint={atMountPoint} saysSignInOutage={saysSignInOutage}>
      <ErrorBody code={code} text={text} hint={hint} correlationId={correlationId} codeLabel={t('error.code')}>
        {children}
      </ErrorBody>
    </ShellPage>
  );
}

/** The part below the h1; AppError (no router, no template, no catalogue) uses it too. */
export function ErrorBody({
  code,
  text,
  hint,
  correlationId,
  codeLabel,
  children,
}: Omit<ErrorViewProps, 'title' | 'atMountPoint' | 'saysSignInOutage'> & {
  /** What stands before the correlation id. */
  codeLabel: string;
}) {
  return (
    <div className={styles.view} data-error-view="">
      <p className={actions.muted}>{text}</p>
      {hint ? <p className={actions.hint}>{hint}</p> : null}
      {correlationId ? (
        <p className={actions.hint}>
          {codeLabel} <code className={styles.correlation}>{correlationId}</code>
        </p>
      ) : null}
      {children ? <div className={actions.row}>{children}</div> : null}
      {code ? (
        <span className={styles.code} aria-hidden="true">
          {code}
        </span>
      ) : null}
    </div>
  );
}
