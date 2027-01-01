import { useTranslation } from '@mish/i18n';
import { OriginFields, type OriginValues } from '@mish/remote-kit/origin-fields';
import { TextField } from '@mish/ui/text-field';
import styles from './ModelForm.module.css';

/** "Základní údaje": the name and the description for students. */
export function BasicsPanel({
  baseId,
  name,
  onName,
  description,
  onDescription,
  origin,
  onOrigin,
  nameError,
}: {
  baseId: string;
  name: string;
  onName: (name: string) => void;
  description: string;
  onDescription: (description: string) => void;
  origin: OriginValues;
  onOrigin: (origin: OriginValues) => void;
  /** After a refused save. */
  nameError?: string | undefined;
}) {
  const { t } = useTranslation('models');
  return (
    <section aria-labelledby={`${baseId}-basics`} className={styles.panel}>
      <h2 id={`${baseId}-basics`} className={styles.h2}>
        {t('form.basics')}
      </h2>
      <TextField
        label={t('form.name')}
        value={name}
        onChange={onName}
        isRequired
        maxLength={200}
        {...(nameError ? { isInvalid: true, errorMessage: nameError } : {})}
      />
      <div className={styles.field}>
        <label htmlFor={`${baseId}-description`} className={styles.label}>
          {t('form.description')}
        </label>
        <textarea
          id={`${baseId}-description`}
          className={styles.textarea}
          value={description}
          maxLength={2000}
          rows={4}
          aria-describedby={`${baseId}-description-hint`}
          onChange={(event) => onDescription(event.currentTarget.value)}
        />
        <p id={`${baseId}-description-hint`} className={styles.hint}>
          {t('form.descriptionHint')}
        </p>
      </div>
      <div role="group" aria-labelledby={`${baseId}-origin`} className={styles.field}>
        <h3 id={`${baseId}-origin`} className={styles.label}>
          {t('form.origin.title')}
        </h3>
        <OriginFields value={origin} authorHint={t('form.origin.authorHint')} onChange={onOrigin} />
      </div>
    </section>
  );
}
