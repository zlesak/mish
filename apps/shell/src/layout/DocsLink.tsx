import { CircleHelp } from 'lucide-react';
import { useTranslation } from '@mish/i18n';
import { paths } from '../paths';
import styles from './HeaderActions.module.css';

/** "?" in the header (#61): the documentation (lazy shell route, M2-13). */
export function DocsLink() {
  const { t } = useTranslation('shell');
  const label = t('header.docs');
  return (
    <a className={styles.icon} href={paths.docs} aria-label={label} title={label}>
      <CircleHelp className={styles.glyph} strokeWidth={1.75} aria-hidden="true" focusable="false" />
    </a>
  );
}
