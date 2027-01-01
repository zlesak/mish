import { useEffect, useState, useSyncExternalStore } from 'react';
import { useAuth } from '@mish/auth';
import { useGetMyLearningData } from '@mish/api-client/analytics';
import { hasCatalog, useTranslation } from '@mish/i18n';
import { Button, linkButtonClass } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { MAIN_CONTENT_ID } from '@mish/ui/page';
import { useCookiesSeen } from '../cookies/CookieNotice';
import { infoHref, paths } from '../paths';
import { tourRunning } from '../tour/state';
import styles from './DataNotice.module.css';
import { dataNoticeKind, DataNoticeText, type DataNoticeKind } from './DataNoticeText';
import { putDataNoticeAway, useDataNoticePending } from './state';

/**
 * The notice about the data on learning at the first sign-in (AN-070), on the overview: in the flow of the page, never
 * over it, and nothing to agree to. It comes after the cookie strip and before the offer of the tour, one at a time.
 * A student who has objected already is not shown it. Its sentences hold whatever the server answers, so the page does
 * not wait for it (no shift of the layout).
 */
export function DataNoticeSlot() {
  const { user, hasRole } = useAuth();
  // No namespace here: the page never waits for the notice's texts (#818).
  const { i18n } = useTranslation();
  const pending = useDataNoticePending(user?.id);
  const cookiesSeen = useCookiesSeen();
  const touring = useSyncExternalStore(tourRunning.subscribe, tourRunning.get, () => false);
  const kind = dataNoticeKind(hasRole);
  const wanted = pending && cookiesSeen && !touring && hasCatalog(i18n, 'study');
  const data = useGetMyLearningData({ query: { enabled: wanted && kind === 'student', retry: false } });
  const objected = data.data?.objection.objection === true;
  const userId = user?.id;
  useEffect(() => {
    if (objected && userId) putDataNoticeAway(userId);
  }, [objected, userId]);
  if (!wanted || !userId || objected) return null;
  return <Notice kind={kind} userId={userId} />;
}

function Notice({ kind, userId }: { kind: DataNoticeKind; userId: string }) {
  const { t } = useTranslation('study');
  const title = kind === 'student' ? t('study:notice.student.title') : t('study:notice.staff.title');
  // A live region says what is put into it after it is there; the focus stays where it is.
  const [said, setSaid] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSaid(title), 100);
    return () => clearTimeout(timer);
  }, [title]);
  const away = () => putDataNoticeAway(userId);
  return (
    <section aria-label={title}>
      <p className={styles.unseen} role="status">
        {said}
      </p>
      <Notification tone="info" live="off" title={title}>
        <DataNoticeText kind={kind} />
        <div className={styles.actions}>
          {kind === 'student' ? (
            <a href={`${paths.profile}#learning-data`} className={linkButtonClass('secondary')} onClick={away}>
              {t('study:notice.objectionLink')}
            </a>
          ) : null}
          <a href={infoHref('learning-analytics')}>{t('study:notice.more')}</a>
          <Button
            variant="quiet"
            onPress={() => {
              away();
              // The button goes with the notice: the focus goes to the page, not to <body>.
              document.getElementById(MAIN_CONTENT_ID)?.focus();
            }}
          >
            {t('study:notice.dismiss')}
          </Button>
        </div>
      </Notification>
    </section>
  );
}
