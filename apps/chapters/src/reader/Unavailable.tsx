import { Link } from 'react-router';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { StatePage } from '@mish/remote-kit/state-page';
import { courseHref } from '@mish/course-context';
import { linkButtonClass } from '@mish/ui/link-button';
import { hrefs } from '../routes';

/**
 * PV-13 (#54): the chapter was readable, and a later call for it (the chapter read again, the reading progress) says
 * it is not there any more (404): deleted, or the reader's access ended. Not an error: a page that says so and leads
 * back to the listing, and to the course when the chapter was read in one (`?course=`, #389). Part of the reader's
 * lazy chunk (never in the remoteEntry or the App expose).
 */
export default function Unavailable({
  Page,
  basePath,
  courseId = null,
  error,
}: Pick<RemoteAppProps, 'Page' | 'basePath'> & { courseId?: string | null; error: unknown }) {
  const { t } = useTranslation('chapters');
  return (
    <StatePage
      Page={Page}
      kind="unavailable"
      title={t('reader.gone.title')}
      text={t('reader.gone.text')}
      actions={
        <>
          {courseId ? (
            <Link className={linkButtonClass('primary')} to={courseHref(courseId)}>
              {t('reader.course.back')}
            </Link>
          ) : null}
          <Link
            className={courseId ? linkButtonClass('secondary') : linkButtonClass('primary')}
            to={hrefs.list(basePath)}
          >
            {t('reader.backToList')}
          </Link>
        </>
      }
      error={error}
    />
  );
}
