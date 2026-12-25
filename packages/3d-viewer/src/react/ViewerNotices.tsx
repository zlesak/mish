import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import type { useViewerController } from './useViewerController';
import styles from './ModelViewer.module.css';

/** The scene threw while rendering: all there is to show in its place. */
export function ViewerFailed({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation('viewer');
  return (
    <div className={styles.viewer} data-viewer-state="error">
      <Notification
        tone="danger"
        title={t('error.title')}
        action={
          <Button variant="secondary" onPress={onRetry}>
            {t('error.retry')}
          </Button>
        }
      >
        {t('error.body')}
      </Notification>
    </div>
  );
}

/** The viewer's own notices about the model on screen; the host places them. */
export function ViewerNotices({
  scene,
  onRedraw,
  onRetry,
}: {
  scene: Pick<
    ReturnType<typeof useViewerController>,
    'lost' | 'refused' | 'cancelled' | 'unavailable' | 'failed' | 'textureOnly'
  >;
  /** "Zkusit znovu" after a lost context. */
  onRedraw: () => void;
  /** "Zkusit znovu" and "Načíst znovu": a new scene. */
  onRetry: () => void;
}) {
  const { lost, refused, cancelled, unavailable, failed, textureOnly } = scene;
  const { t } = useTranslation('viewer');
  return (
    <>
      {lost ? (
        <Notification
          tone="danger"
          title={t('contextLost.title')}
          action={
            <Button variant="secondary" onPress={onRedraw}>
              {t('error.retry')}
            </Button>
          }
        >
          {refused ? t('contextLost.still', { count: refused }) : t('contextLost.body')}
        </Notification>
      ) : null}
      {cancelled && !lost ? (
        <Notification
          tone="info"
          title={t('cancelled.title')}
          action={
            <Button variant="secondary" onPress={onRetry}>
              {t('cancelled.retry')}
            </Button>
          }
        />
      ) : null}
      {unavailable ? (
        <Notification tone="info" live="off" title={t('unavailable.title')}>
          {t('unavailable.body')}
        </Notification>
      ) : null}
      {failed && !lost ? (
        <Notification
          tone="danger"
          title={textureOnly ? t('error.textureTitle') : t('error.title')}
          action={
            <Button variant="secondary" onPress={onRetry}>
              {t('error.retry')}
            </Button>
          }
        >
          {textureOnly ? t('error.textureBody') : t('error.body')}
        </Notification>
      ) : null}
    </>
  );
}
