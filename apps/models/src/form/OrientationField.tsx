// PV-14 (#296, MOD-034, R94): the optional anatomical orientation of a model in its form – which axis of the model
// points to the front and which up. With it the viewer's view cube names its views by Latin directions (Anterior,
// Cranialis …); the form's model preview shows that cube live. No viewer code here: the preview passes the value to
// `ModelViewer` (its existing `orientation` prop), so this field adds nothing to the remote's entry chunk.
import { useEffect, useId, useRef, type Ref } from 'react';
import type { ModelAxis, ModelOrientation } from '@mish/api-client/models';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Toggletip } from '@mish/ui/toggletip';
import styles from './ModelForm.module.css';

const AXES: readonly ModelAxis[] = ['+x', '-x', '+y', '-y', '+z', '-z'];

/** What "Nastavit orientaci" starts with: front +Z, up +Y (the glTF convention, so often right as it is). */
export const DEFAULT_ORIENTATION: ModelOrientation = { front: '+z', up: '+y' };

/**
 * The orientation after the teacher chose `axis` for one direction. The two directions stay perpendicular (MOD-034): a
 * choice on the axis of the other direction moves the other one to this direction's previous value (front +Z, up +Y,
 * front set to +Y → up +Z), so the form never holds an orientation the API refuses.
 */
export function chooseAxis(
  current: ModelOrientation,
  which: keyof ModelOrientation,
  axis: ModelAxis,
): ModelOrientation {
  const other = which === 'front' ? 'up' : 'front';
  const next = { ...current, [which]: axis };
  if (axis[1] === current[other][1]) next[other] = current[which];
  return next;
}

/** The same orientation (or both none): the form is unchanged. */
export const sameOrientation = (a: ModelOrientation | null, b: ModelOrientation | null): boolean =>
  a === null || b === null ? a === b : a.front === b.front && a.up === b.up;

/** "+X", "−Y": the axis as the view cube writes it. */
const axisText = (axis: ModelAxis): string => axis.toUpperCase().replace('-', '−');

export interface OrientationFieldProps {
  /** The orientation in the form; null = none (the cube shows axes only). */
  value: ModelOrientation | null;
  onChange: (value: ModelOrientation | null) => void;
}

/** One direction's axis: a native select (keyboard and screen reader as is), its label naming the direction. */
function AxisSelect({
  id,
  which,
  value,
  onChange,
  ref,
}: {
  id: string;
  which: keyof ModelOrientation;
  value: ModelOrientation;
  onChange: (value: ModelOrientation) => void;
  ref?: Ref<HTMLSelectElement>;
}) {
  const { t } = useTranslation('models');
  return (
    <div className={styles.axis}>
      <label htmlFor={id} className={styles.label}>
        {which === 'front' ? t('form.orientation.front') : t('form.orientation.up')}
      </label>
      <select
        ref={ref}
        id={id}
        value={value[which]}
        onChange={(event) => onChange(chooseAxis(value, which, event.currentTarget.value as ModelAxis))}
      >
        {AXES.map((axis) => (
          <option key={axis} value={axis}>
            {axisText(axis)}
          </option>
        ))}
      </select>
    </div>
  );
}

export function OrientationField({ value, onChange }: OrientationFieldProps) {
  const { t } = useTranslation('models');
  const id = useId();
  // DEVCR-PV-14 MINOR-1 (WCAG 2.4.3): the pressed button unmounts, so focus moves on to what replaced it – the front
  // select after "Nastavit orientaci", the set button after "Smazat orientaci" – instead of falling to <body>.
  const frontRef = useRef<HTMLSelectElement>(null);
  // @mish/ui Button takes no ref: its wrapper holds it.
  const setRef = useRef<HTMLDivElement>(null);
  const focusNextRef = useRef<'front' | 'set' | null>(null);
  const isSet = value !== null;
  useEffect(() => {
    const target =
      focusNextRef.current === 'front'
        ? frontRef.current
        : focusNextRef.current === 'set'
          ? setRef.current?.querySelector('button')
          : null;
    focusNextRef.current = null;
    target?.focus();
  }, [isSet]);
  return (
    <div role="group" aria-labelledby={`${id}-title`} aria-describedby={`${id}-hint`} className={styles.strip}>
      <span className={styles.stripTitle}>
        <span id={`${id}-title`} className={styles.label}>
          {t('form.orientation.title')}
        </span>
        <Toggletip label={t('form.orientation.help')} icon={<span aria-hidden="true">?</span>}>
          {t('form.orientation.hint')}
        </Toggletip>
        <span id={`${id}-hint`} hidden>
          {t('form.orientation.hint')}
        </span>
      </span>
      {value === null ? (
        <>
          <p className={styles.stripText}>{t('form.orientation.none')}</p>
          <div ref={setRef}>
            <Button
              variant="quiet"
              onPress={() => {
                focusNextRef.current = 'front';
                onChange(DEFAULT_ORIENTATION);
              }}
            >
              {t('form.orientation.set')}
            </Button>
          </div>
        </>
      ) : (
        <>
          <AxisSelect ref={frontRef} id={`${id}-front`} which="front" value={value} onChange={onChange} />
          <AxisSelect id={`${id}-up`} which="up" value={value} onChange={onChange} />
          <div>
            <Button
              variant="quiet"
              onPress={() => {
                focusNextRef.current = 'set';
                onChange(null);
              }}
            >
              {t('form.orientation.clear')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
