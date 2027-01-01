// "Původ díla" of the form (MOD-052): the author of the work, its source and its licence, all optional.
import { useId, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import { LICENCES, useLicenceName } from '@mish/remote-kit/origin-line';
import { TextField } from '@mish/ui/text-field';
import styles from './ModelForm.module.css';
import type { OriginValues } from './details';

const NONE = 'none';
const OTHER = 'other';
const listed = (license: string) => (LICENCES as readonly string[]).includes(license);

export function OriginFields({ value, onChange }: { value: OriginValues; onChange: (value: OriginValues) => void }) {
  const { t } = useTranslation('models');
  const licence = useLicenceName();
  const titleId = useId();
  const licenceId = useId();
  // "Jiná" is chosen before its text is typed.
  const [own, setOwn] = useState(() => value.license !== '' && !listed(value.license));
  const chosen = own ? OTHER : value.license === '' ? NONE : value.license;
  return (
    <div role="group" aria-labelledby={titleId} className={styles.field}>
      <h3 id={titleId} className={styles.label}>
        {t('form.origin.title')}
      </h3>
      <TextField
        label={t('form.origin.author')}
        description={t('form.origin.authorHint')}
        value={value.author}
        onChange={(author) => onChange({ ...value, author })}
        maxLength={200}
      />
      <TextField
        label={t('form.origin.source')}
        description={t('form.origin.sourceHint')}
        value={value.source}
        onChange={(source) => onChange({ ...value, source })}
        maxLength={2048}
      />
      {/* A native select like the orientation's: @mish/ui/select would add its popover and listbox, 50 kB, to the
          form's first load (nfr.md shared row). */}
      <div data-origin="licence" className={styles.licence}>
        <label htmlFor={licenceId} className={styles.label}>
          {t('form.origin.licence')}
        </label>
        <select
          id={licenceId}
          value={chosen}
          onChange={(event) => {
            const id = event.currentTarget.value;
            setOwn(id === OTHER);
            onChange({ ...value, license: id === NONE || id === OTHER ? '' : id });
          }}
        >
          <option value={NONE}>{t('form.origin.none')}</option>
          {LICENCES.map((id) => (
            <option key={id} value={id}>
              {licence(id)}
            </option>
          ))}
          <option value={OTHER}>{t('form.origin.other')}</option>
        </select>
      </div>
      {own ? (
        <div data-origin="other">
          <TextField
            label={t('form.origin.otherText')}
            value={value.license}
            onChange={(license) => onChange({ ...value, license })}
            maxLength={200}
          />
        </div>
      ) : null}
    </div>
  );
}
