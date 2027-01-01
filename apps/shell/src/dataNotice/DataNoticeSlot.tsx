import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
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

/** How long a student's notice waits for the answer about the objection before it is shown without it. */
export const SLOW_ANSWER_MS = 1500;

/**
 * The notice about the data on learning at the first sign-in (AN-070), on the overview: in the flow of the page, never
 * over it, and nothing to agree to. It comes after the cookie strip and before the offer of the tour, one at a time.
 * A student who has objected already is not shown it, so a student's waits for the server's answer; after an error or
 * {@link SLOW_ANSWER_MS} it is shown without it.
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
  const asks = wanted && kind === 'student';
  const data = useGetMyLearningData({ query: { enabled: asks, retry: false } });
  const late = useLate(asks && !data.isFetched);
  const objected = data.data?.objection.objection === true;
  const userId = user?.id;
  // The answer came in time: put away without having been shown.
  const unseen = objected && !late;
  useEffect(() => {
    if (unseen && userId) putDataNoticeAway(userId);
  }, [unseen, userId]);
  const ready = kind !== 'student' || data.isFetched || late;
  if (!wanted || !userId || !ready || unseen) return null;
  return <Notice kind={kind} userId={userId} objected={objected} />;
}

/** Whether `waiting` has lasted {@link SLOW_ANSWER_MS}; it stays so once it has. */
function useLate(waiting: boolean): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setTimeout(() => setLate(true), SLOW_ANSWER_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  return late;
}

/** An objection learnt of after the notice was shown: it goes, but never from under the keyboard. */
function useLeaveOnObjection(ref: RefObject<HTMLElement | null>, objected: boolean, userId: string): void {
  useEffect(() => {
    const section = ref.current;
    if (!objected || !section) return undefined;
    if (!section.contains(document.activeElement)) {
      putDataNoticeAway(userId);
      return undefined;
    }
    const left = (event: FocusEvent) => {
      if (!section.contains(event.relatedTarget as Node | null)) putDataNoticeAway(userId);
    };
    section.addEventListener('focusout', left);
    return () => section.removeEventListener('focusout', left);
  }, [ref, objected, userId]);
}

function Notice({ kind, userId, objected }: { kind: DataNoticeKind; userId: string; objected: boolean }) {
  const { t } = useTranslation('study');
  const ref = useRef<HTMLElement>(null);
  useLeaveOnObjection(ref, objected, userId);
  const title = kind === 'student' ? t('study:notice.student.title') : t('study:notice.staff.title');
  // A live region says what is put into it after it is there; the focus stays where it is.
  const [said, setSaid] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSaid(title), 100);
    return () => clearTimeout(timer);
  }, [title]);
  return (
    <section ref={ref} aria-label={title}>
      <p className={styles.unseen} role="status">
        {said}
      </p>
      <Notification tone="info" live="off" title={title}>
        <DataNoticeText kind={kind} />
        <div className={styles.actions}>
          {/* The link leaves the notice there until the objection is made or "Skrýt": one that removed itself in the
              click would break opening it in a new tab. */}
          {kind === 'student' ? (
            <a href={`${paths.profile}#learning-data`} className={linkButtonClass('secondary')}>
              {t('study:notice.objectionLink')}
            </a>
          ) : null}
          <a href={infoHref('learning-analytics')}>{t('study:notice.more')}</a>
          <Button
            variant="quiet"
            onPress={() => {
              putDataNoticeAway(userId);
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
