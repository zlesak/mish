import type { ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import { ShellPage } from '../layout/ShellPage';
import actions from '../layout/actions.module.css';
import styles from './ErrorView.module.css';

export interface ErrorViewProps {
  /** The h1 and document title. */
  title: string;
  /** HTTP-like code shown large (404, 403, 500); decorative, the title says what happened. */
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

/** Body of an error page inside the shell's template (one h1, header, footer, title "MISH – <title>"). */
export function ErrorView({ title, atMountPoint, saysSignInOutage, children, ...body }: ErrorViewProps) {
  const { code, text, hint, correlationId } = body;
  return (
    <ShellPage title={title} atMountPoint={atMountPoint} saysSignInOutage={saysSignInOutage}>
      <ErrorBody code={code} text={text} hint={hint} correlationId={correlationId}>
        {children}
      </ErrorBody>
    </ShellPage>
  );
}

/** The part below the h1; AppError (no router, no template) uses it too. */
export function ErrorBody({
  code,
  text,
  hint,
  correlationId,
  children,
}: Omit<ErrorViewProps, 'title' | 'atMountPoint' | 'saysSignInOutage'>) {
  const { t } = useTranslation('shell');
  return (
    <div className={styles.view}>
      {code ? (
        <span className={styles.code} aria-hidden="true">
          {code}
        </span>
      ) : null}
      <p className={actions.muted}>{text}</p>
      {hint ? <p className={actions.hint}>{hint}</p> : null}
      {correlationId ? (
        <p className={actions.hint}>
          {t('error.code')} <code className={styles.correlation}>{correlationId}</code>
        </p>
      ) : null}
      {children ? <div className={actions.row}>{children}</div> : null}
    </div>
  );
}
