import { useAuth } from '@mish/auth';
import { hasFailed, useTranslation } from '@mish/i18n';
import { DataNoticeSlot } from '../dataNotice/DataNoticeSlot';
import { useDataNoticePending } from '../dataNotice/state';
import { ShellPage } from '../layout/ShellPage';
import { paths } from '../paths';
import { WithTexts } from '../texts';
import { isOffered, TourOfferSlot, usePhone } from '../tour/TourOfferSlot';
import { ButtonLink } from './Block';
import styles from './Dashboard.module.css';
import { StudentDashboard } from './StudentDashboard';
import { TeacherDashboard } from './TeacherDashboard';

/**
 * Přehled po přihlášení (/dashboard, #63, R54): a lazy chunk of the shell, composed by the UI from existing listings
 * (R55). A teacher gets the teacher's blocks, everybody else (every signed-in user is a student, D1) the student's.
 * Every block has its own query, skeleton, empty state and error, so one failing request never breaks the page.
 */
export default function DashboardPage() {
  const { user, hasRole } = useAuth();
  const teacher = hasRole('teacher');
  // The texts of "Moje studium" (a student's) and of the tour's offer come beside the overview's: both are there with
  // the page, without one more round trip or a shift.
  const study = !teacher && !hasRole('admin');
  // The notice about the data on learning has its texts there too.
  const notice = useDataNoticePending(user?.id);
  // One that failed before is left to the block, so that only the block waits for it.
  useTranslation([
    'dashboard',
    ...((study || notice) && !hasFailed('study') ? ['study'] : []),
    ...(user && isOffered(user) ? ['tour'] : []),
  ]);
  return (
    // #818: without its own texts the overview is a failed page, never keys.
    <WithTexts namespaces={['dashboard']}>
      <Overview />
    </WithTexts>
  );
}

function Overview() {
  const { hasRole } = useAuth();
  const teacher = hasRole('teacher');
  const { t } = useTranslation(['shell', 'dashboard']);
  const phone = usePhone();
  return (
    <ShellPage
      // #855: named like its menu item; the first block follows at once, a phone's first view included.
      title={t('shell:nav.dashboard')}
      // #474: the offer opens the page; on a phone it is one line under the heading, above what the cookie bar covers.
      notice={phone ? undefined : <TourOfferSlot />}
    >
      {/* AN-070: under the heading at every width. */}
      <DataNoticeSlot />
      {phone ? <TourOfferSlot /> : null}
      {/* #1061: the admin's way to a person, to what they own and to hand it over. */}
      {hasRole('admin') ? (
        <p className={styles.adminLinks}>
          <ButtonLink href={paths.people}>{t('dashboard:findPerson')}</ButtonLink>
          <ButtonLink href={paths.useSummary}>{t('dashboard:useSummary')}</ButtonLink>
        </p>
      ) : null}
      {teacher ? <TeacherDashboard /> : <StudentDashboard />}
    </ShellPage>
  );
}
