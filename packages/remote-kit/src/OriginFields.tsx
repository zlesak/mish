// The fields of a work's origin (MOD-052, CH-069): author, source and licence, all optional; the same for a model and
// for a picture of a chapter. The caller gives them their heading and the room around them.
import { useId, useState } from 'react';
import { CREDIT_MAX, LICENCES } from '@mish/content/credit';
import { useTranslation } from '@mish/i18n';
import { TextField } from '@mish/ui/text-field';
import { useLicenceName } from './OriginLine';
import styles from './OriginFields.module.css';

/** The origin as typed: '' = not said. */
export interface OriginValues {
  author: string;
  source: string;
  license: string;
}

const NONE = 'none';
const OTHER = 'other';
const listed = (license: string) => (LICENCES as readonly string[]).includes(license);

export function OriginFields({
  value,
  authorHint,
  onChange,
}: {
  value: OriginValues;
  /** Who is meant by the author of this work. */
  authorHint: string;
  onChange: (value: OriginValues) => void;
}) {
  const { t } = useTranslation('common');
  const licence = useLicenceName();
  const licenceId = useId();
  // "Jiná" is chosen before its text is typed.
  const [own, setOwn] = useState(() => value.license !== '' && !listed(value.license));
  const chosen = own ? OTHER : value.license === '' ? NONE : value.license;
  return (
    <>
      <TextField
        label={t('origin.author')}
        description={authorHint}
        value={value.author}
        onChange={(author) => onChange({ ...value, author })}
        maxLength={CREDIT_MAX.author}
      />
      <TextField
        label={t('origin.source')}
        description={t('origin.sourceHint')}
        value={value.source}
        onChange={(source) => onChange({ ...value, source })}
        maxLength={CREDIT_MAX.source}
      />
      {/* A native select: @mish/ui/select would add its popover and listbox, 50 kB, to a form's load (nfr.md). */}
      <div data-origin="licence" className={styles.licence}>
        <label htmlFor={licenceId} className={styles.label}>
          {t('origin.licence')}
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
          <option value={NONE}>{t('origin.none')}</option>
          {LICENCES.map((id) => (
            <option key={id} value={id}>
              {licence(id)}
            </option>
          ))}
          <option value={OTHER}>{t('origin.other')}</option>
        </select>
      </div>
      {own ? (
        <div data-origin="other">
          <TextField
            label={t('origin.otherText')}
            value={value.license}
            onChange={(license) => onChange({ ...value, license })}
            maxLength={CREDIT_MAX.license}
          />
        </div>
      ) : null}
    </>
  );
}
