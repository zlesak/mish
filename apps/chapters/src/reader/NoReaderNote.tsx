import { useListChapterAccessGrants } from '@mish/api-client/chapters';
import { useTranslation } from '@mish/i18n';
import links from '../common/links.module.css';
import { needsGrantWarning } from './access-grants';
import styles from './Reader.module.css';

/**
 * For whoever manages a published chapter that no student reads (CRS-013): said at the top of its page, with the way to
 * "Zpřístupnění" under the text. Same query as that panel (one request).
 */
export function NoReaderNote({ chapterId }: { chapterId: string }) {
  const { t } = useTranslation('chapters');
  const grants = useListChapterAccessGrants(chapterId);
  if (!grants.data || !needsGrantWarning('published', grants.data)) return null;
  return (
    <p className={styles.description}>
      {t('reader.nobody.text')}{' '}
      <a className={links.quietLink} href="#access-title">
        {t('reader.nobody.link')}
      </a>
    </p>
  );
}
