import { CircleHelp } from 'lucide-react';
import { useTranslation } from '@mish/i18n';
import { infoHref } from '../paths';
import styles from './HeaderActions.module.css';

/** "?" in the header (#61): the documentation (in M1 the section of the information page, #39). */
export function DocsLink() {
  const { t } = useTranslation('shell');
  const label = t('header.docs');
  return (
    <a className={styles.icon} href={infoHref('dokumentace')} aria-label={label} title={label}>
      <CircleHelp className={styles.glyph} strokeWidth={1.75} aria-hidden="true" focusable="false" />
    </a>
  );
}
