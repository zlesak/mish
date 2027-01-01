import { useTranslation } from '@mish/i18n';
import styles from './DataNotice.module.css';

/** Whom the sentences are about: learning records are made of students alone (AN-012), and only they can object. */
export type DataNoticeKind = 'student' | 'teacher' | 'admin';

export const dataNoticeKind = (hasRole: (role: 'teacher' | 'admin') => boolean): DataNoticeKind => {
  if (hasRole('admin')) return 'admin';
  return hasRole('teacher') ? 'teacher' : 'student';
};

/**
 * The few sentences of the notice at the first sign-in (AN-070), also in the profile of a teacher or an admin: what
 * is recorded, who sees it, that a student can object; the details are on the information page. Each holds whether or
 * not collection is on.
 */
export function DataNoticeText({ kind }: { kind: DataNoticeKind }) {
  const { t } = useTranslation('study');
  const parts =
    kind === 'student'
      ? [t('study:notice.student.results'), t('study:notice.student.analytics'), t('study:notice.student.objection')]
      : [
          kind === 'admin' ? t('study:notice.staff.admin') : t('study:notice.staff.teacher'),
          t('study:notice.staff.own'),
        ];
  return (
    <div className={styles.text}>
      {parts.map((part) => (
        <p key={part}>{part}</p>
      ))}
    </div>
  );
}
