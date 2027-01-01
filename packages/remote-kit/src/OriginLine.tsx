// The origin of a work (MOD-052): its author, source and licence as one quiet line, the same on the model's detail and
// in the chapter reader. The author of the work is not who uploaded the file.
import { externalHref } from '@mish/content/links';
import { useTranslation } from '@mish/i18n';
import styles from './OriginLine.module.css';

/** The licences offered by name; anything else the teacher writes is shown as written. */
export const LICENCES = ['CC BY 4.0', 'CC BY-SA 4.0', 'CC0 1.0', 'own-work', 'with-permission'] as const;

export interface WorkOrigin {
  author?: string | null | undefined;
  source?: string | null | undefined;
  license?: string | null | undefined;
}

/** The name of a licence as people read it. */
export function useLicenceName() {
  const { t } = useTranslation('common');
  return (license: string) => {
    if (license === 'own-work') return t('origin.ownWork');
    if (license === 'with-permission') return t('origin.withPermission');
    return license;
  };
}

export function OriginLine({
  origin,
  subject,
}: {
  origin: WorkOrigin | null | undefined;
  /** What the line is about, where the page shows more than it (the reader: the model's name). */
  subject?: string | undefined;
}) {
  const { t } = useTranslation('common');
  const licence = useLicenceName();
  const { author, source, license } = origin ?? {};
  if (!author && !source && !license) return null;
  // A link only when the source is a safe web address; any other text is shown as text.
  const sourceHref = source ? externalHref(source) : null;
  return (
    <p className={styles.line}>
      {subject ? <span>{subject}</span> : null}
      {author ? <span>{t('origin.authorOf', { name: author })}</span> : null}
      {source ? (
        <span>
          {t('origin.source')}:{' '}
          {sourceHref ? (
            <a href={sourceHref} target="_blank" rel="noopener noreferrer">
              {source}
            </a>
          ) : (
            source
          )}
        </span>
      ) : null}
      {license ? <span>{t('origin.licenceOf', { name: licence(license) })}</span> : null}
    </p>
  );
}
