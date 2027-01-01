// The save bar of the form: the state of the model, what the check found, and the buttons of a save.
import { useCallback, useRef, type Ref } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { FindingList, type CheckItem } from '@mish/ui/check-panel';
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
  published,
  publishUnknown,
  sending,
  takesLong,
  pending,
  refusals,
  findings,
  files,
  onCancel,
  onSaveDraft,
  onPublish,
}: {
  ref: Ref<HTMLDivElement>;
  baseId: string;
  state: SaveState;
  published: boolean;
  publishUnknown: boolean;
  /** A save or the check before it is on its way. */
  sending: boolean;
  takesLong: boolean;
  /** How many files are still checked. */
  pending: number;
  /** The refused presses of a save, and the errors that refused them. */
  refusals: number;
  findings: readonly CheckItem[];
  files: { count: number; size: number };
  onCancel: () => void;
  onSaveDraft: () => void;
  onPublish: () => void;
}) {
  const { t } = useTranslation('models');
  const sizeText = useSizeText();
  const pressedRef = useRef<HTMLElement>(null);
  // Stable: a new function would take the focus again at every render.
  const takeFocus = useCallback((node: HTMLDivElement) => {
    node.focus();
    // The notice goes once its reasons do: the keyboard goes back to the button that was refused.
    return () => {
      if (!node.contains(document.activeElement)) return;
      const button = pressedRef.current;
      // After the commit: a focus inside it is refused by React, and a form that was left has no button any more.
      queueMicrotask(() => {
        if (button?.isConnected && document.activeElement === document.body) button.focus();
      });
    };
  }, []);
  const { saving, checking, impact } = state;
  const checks = (button: 'draft' | 'main') => checking === button && impact === null;
  const pendingLabel = saving ? t('form.saving') : t('form.impact.checking');
  const draftWaits = saving?.publish === false || checks('draft');
  const mainWaits = saving?.publish === true || checks('main');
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
        <>
          {takesLong ? (
            <Notification tone="warning" title={t('common:save.slow.title')}>
              <p>{t('common:save.slow.text')}</p>
            </Notification>
          ) : null}
          {refusals > 0 ? (
            // A new one for every refused press, so that it takes the focus again.
            <div key={refusals} ref={takeFocus} tabIndex={-1}>
              <Notification tone="danger" title={t('form.blocked')}>
                <FindingList items={findings} />
              </Notification>
            </div>
          ) : null}
        </>
      }
      hint={
        <p id={`${baseId}-who`} className={styles.barHint}>
          {published || refusals > 0 ? '' : t('whoSees')}
        </p>
      }
      more={[
        {
          id: 'cancel',
          label: t('form.discard'),
          onAction: onCancel,
          control: (
            <Button variant="quiet" onPress={onCancel}>
              {t('form.discard')}
            </Button>
          ),
        },
      ]}
    >
      {published ? null : (
        <Button
          key="draft"
          variant="secondary"
          data-save-button="draft"
          // #764: a disabled button loses the focus to <body>; the pending one takes no press as it is.
          isDisabled={sending && !draftWaits}
          isPending={draftWaits}
          pendingLabel={pendingLabel}
          onPress={(e) => {
            pressedRef.current = e.target as HTMLElement;
            onSaveDraft();
          }}
        >
          {t('form.saveDraft')}
        </Button>
      )}
      {/* NAV-028: a published model is only saved. One node with "Publikovat", so the keyboard stays on it when the
          model turns out published under the open form. */}
      <Button
        key="main"
        data-save-button={published ? 'draft' : 'main'}
        isDisabled={sending && !(published ? draftWaits : mainWaits)}
        isPending={published ? draftWaits : mainWaits}
        pendingLabel={pendingLabel}
        onPress={(e) => {
          pressedRef.current = e.target as HTMLElement;
          if (published) onSaveDraft();
          else onPublish();
        }}
        aria-describedby={published ? undefined : `${baseId}-who`}
      >
        {published ? t('form.save') : t('form.publish')}
      </Button>
    </SaveBar>
  );
}
