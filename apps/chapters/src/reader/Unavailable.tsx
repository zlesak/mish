import { Link } from 'react-router';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { hrefs } from '../routes';
import styles from './Reader.module.css';

/**
 * PV-13 (#54): the chapter was readable, and a later call for it (the chapter read again, the reading progress) says
 * it is not there any more (404): deleted, or the reader's access ended. Not an error: a page that says so and leads
 * back to the listing. Part of the reader's lazy chunk (never in the remoteEntry or the App expose).
 */
export default function Unavailable({ Page, basePath }: Pick<RemoteAppProps, 'Page' | 'basePath'>) {
  const { t } = useTranslation('chapters');
  return (
    <Page title={t('reader.gone.title')}>
      <div className={styles.error}>
        <p>{t('reader.gone.text')}</p>
        <div className={styles.errorActions}>
          <Link className={styles.primaryLink} to={hrefs.list(basePath)}>
            {t('reader.backToList')}
          </Link>
        </div>
      </div>
    </Page>
  );
}
