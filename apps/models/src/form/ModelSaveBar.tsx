// The save bar of the form: the state of the model, what the check found, and the buttons of a save.
import type { Ref } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { SaveBar } from '@mish/ui/save-bar';
import { StatusBadge } from '@mish/ui/status-badge';
import { useSizeText } from './fileText';
import type { SaveState } from './saveState';
import styles from './ModelForm.module.css';

export function ModelSaveBar({
  ref,
  baseId,
  state,
  editing,
  published,
  publishUnknown,
  blocked,
  takesLong,
  errors,
  warnings,
  pending,
  files,
  onCancel,
  onSaveDraft,
  onPublish,
}: {
  ref: Ref<HTMLDivElement>;
  baseId: string;
  state: SaveState;
  editing: boolean;
  published: boolean;
  publishUnknown: boolean;
  blocked: boolean;
  takesLong: boolean;
  /** How many the check found, and how many files are still checked. */
  errors: number;
  warnings: number;
  pending: number;
  files: { count: number; size: number };
  onCancel: () => void;
  onSaveDraft: () => void;
  onPublish: () => void;
}) {
  const { t } = useTranslation('models');
  const sizeText = useSizeText();
  const { saving, checking, impact } = state;
  const checks = (button: 'draft' | 'main') => checking === button && impact === null;
  const pendingLabel = saving ? t('form.saving') : t('form.impact.checking');
  const draftWaits = saving?.publish === false || checks('draft');
  const mainWaits = saving?.publish === true || checks('main');
  const blockedText = pending > 0 ? t('form.publishAfterCheck') : errors > 0 ? t('form.fixErrors') : '';
  return (
    <SaveBar
      ref={ref}
      label={t('form.bar')}
      status={
        <>
          <StatusBadge
            tone={published ? 'success' : 'neutral'}
            label={published ? t('state.published') : publishUnknown ? t('state.unknown') : t('state.draft')}
          />
          <span className={errors ? styles.barErrors : warnings ? styles.barWarnings : undefined}>
            {t('form.checkSummary', { errors: errors, warnings: warnings })}
          </span>
        </>
      }
      summary={
        <>
          {files.count > 0 ? <span>{t('form.files', { count: files.count, size: sizeText(files.size) })}</span> : null}
          {pending > 0 ? <span>{t('form.checking', { count: pending })}</span> : null}
        </>
      }
      // The slow save is said here: in sight from wherever "Uložit" was pressed (#764).
      notices={
        takesLong ? (
          <Notification tone="warning" title={t('common:save.slow.title')}>
            <p>{t('common:save.slow.text')}</p>
          </Notification>
        ) : null
      }
      hint={
        <>
          <p id={`${baseId}-blocked`} className={styles.barHint}>
            {blockedText}
          </p>
          <p id={`${baseId}-who`} className={styles.barHint}>
            {published || blockedText ? '' : t('whoSees')}
          </p>
        </>
      }
      more={[
        {
          id: 'cancel',
          label: t('common.cancel'),
          onAction: onCancel,
          control: (
            <Button variant="quiet" onPress={onCancel}>
              {t('common.cancel')}
            </Button>
          ),
        },
      ]}
    >
      <Button
        variant="secondary"
        data-save-button="draft"
        // #764: a disabled button loses the focus to <body>; the pending one takes no press as it is.
        isDisabled={blocked && !draftWaits}
        isPending={draftWaits}
        pendingLabel={pendingLabel}
        onPress={onSaveDraft}
        aria-describedby={`${baseId}-blocked`}
      >
        {editing ? t('form.save') : t('form.saveDraft')}
      </Button>
      <Button
        data-save-button="main"
        isDisabled={blocked && !mainWaits}
        isPending={mainWaits}
        pendingLabel={pendingLabel}
        onPress={onPublish}
        aria-describedby={`${baseId}-blocked ${baseId}-who`}
      >
        {t('form.publish')}
      </Button>
    </SaveBar>
  );
}
