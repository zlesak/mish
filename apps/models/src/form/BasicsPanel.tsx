import type { ModelOrientation } from '@mish/api-client/models';
import { useTranslation } from '@mish/i18n';
import { TextField } from '@mish/ui/text-field';
import { OrientationField } from './OrientationField';
import styles from './ModelForm.module.css';

/** "Základní údaje": the name, the description for students and the orientation. */
export function BasicsPanel({
  baseId,
  name,
  onName,
  description,
  onDescription,
  orientation,
  onOrientation,
  nameError,
}: {
  baseId: string;
  name: string;
  onName: (name: string) => void;
  description: string;
  onDescription: (description: string) => void;
  orientation: ModelOrientation | null;
  onOrientation: (orientation: ModelOrientation | null) => void;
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
      <OrientationField value={orientation} onChange={onOrientation} />
    </section>
  );
}
