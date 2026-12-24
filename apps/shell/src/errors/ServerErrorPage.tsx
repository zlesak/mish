import { useTranslation } from '@mish/i18n';
import actions from '../layout/actions.module.css';
import { paths } from '../paths';
import { ErrorView } from './ErrorView';
import { reloadForRetry } from './retry';
import { useJustSaved } from './saved';

/** The correlation id of an API failure: Problem `instance` (= X-Request-Id, @mish/api-client) when it is one. */
export function correlationIdOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { instance, status } = error as { instance?: unknown; status?: unknown };
  if (typeof status !== 'number' || status < 500) return undefined;
  // Only an id (UUID or short hex groups), never a free-text field of a response.
  return typeof instance === 'string' && /^[0-9a-f]{4,}(?:-[0-9a-f]{4,}){0,4}$/i.test(instance) ? instance : undefined;
}

/**
 * 500 (#64): something failed on our side. With the correlation id of the failed request when there is one, so the
 * administrator finds it in the log (the same X-Request-Id as the API's ECS log line).
 */
export function ServerErrorPage({
  correlationId,
  atMountPoint = false,
}: {
  correlationId?: string | undefined;
  /** Shown by a remote's boundary at its mount point (RUM gets the mount point, not /unmatched). */
  atMountPoint?: boolean;
}) {
  const { t } = useTranslation('shell');
  const saved = useJustSaved();
  return (
    <ErrorView
      title={t('error.title')}
      code="500"
      text={saved ? t('error.textSaved') : t('error.text')}
      correlationId={correlationId}
      atMountPoint={atMountPoint}
    >
      <button type="button" className={`${actions.button} ${actions.primary}`} onClick={reloadForRetry}>
        {t('error.retry')}
      </button>
      <a className={`${actions.button} ${actions.secondary}`} href={paths.landing}>
        {t('error.home')}
      </a>
    </ErrorView>
  );
}
