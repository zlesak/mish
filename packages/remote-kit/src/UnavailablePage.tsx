import { Link } from 'react-router';
import { useTranslation } from '@mish/i18n';
import { FaultReference, StatePage, type StatePageTemplate } from '@mish/ui/page';
import { useViewer } from './viewer';

/** The group is joined by its code over the list of courses (courses `routes.join`), open to every role (#234). */
const JOIN_PATH = '/courses/join';

/**
 * Content that cannot be opened (D7, #993): the same words whether it is a draft, not opened to this person, deleted or
 * never there, so the page tells nothing about it. A student, who may have a code from the teacher, gets the way to
 * enter it as the main one.
 */
export function UnavailablePage({
  Page,
  error,
  back,
  classes,
  focusHeading,
}: {
  Page: StatePageTemplate;
  /** The failed request. */
  error: unknown;
  /** The ways back, the main one first. */
  back: readonly { to: string; label: string }[];
  /** The remote's own looks of a main and of another link. */
  classes: { primary: string | undefined; secondary: string | undefined };
  focusHeading?: boolean | undefined;
}) {
  const { t } = useTranslation('common');
  const viewer = useViewer();
  const student = viewer.status === 'signed-in' && !viewer.isTeacher && !viewer.isAdmin;
  return (
    <StatePage
      Page={Page}
      kind="unavailable"
      title={t('unavailable.title')}
      focusHeading={focusHeading}
      text={student ? `${t('unavailable.text')} ${t('unavailable.code')}` : t('unavailable.text')}
      actions={
        <>
          {student ? (
            <Link className={classes.primary} to={JOIN_PATH}>
              {t('unavailable.join')}
            </Link>
          ) : null}
          {back.map(({ to, label }, index) => (
            <Link key={to} className={index === 0 && !student ? classes.primary : classes.secondary} to={to}>
              {label}
            </Link>
          ))}
        </>
      }
      reference={<FaultReference error={error} />}
    />
  );
}
