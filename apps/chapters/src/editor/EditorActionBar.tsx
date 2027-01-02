import type { ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { SaveBar } from '@mish/ui/save-bar';
import { StatusBadge } from '@mish/ui/status-badge';
import styles from './Editor.module.css';

export type SaveIntent = 'draft' | 'publish';

export interface EditorActionBarProps {
  /** A stored chapter is edited. */
  editing: boolean;
  published: boolean;
  /** May publish and delete the chapter (ADR 0010 O1). */
  manages: boolean;
  dirty: boolean;
  /** A save has left this editor open: "Zrušit" would sound like taking it back. */
  stayed: boolean;
  /** What is on its way to the server. */
  saving: SaveIntent | 'delete' | null;
  /** The save has had no answer for long: the bar says so. */
  takesLong: boolean;
  /** What the editor says about a save that did not go through (SaveNotices). */
  notices?: ReactNode;
  /** The quiet check (CheckPanel): in the bar, by the buttons it is about. */
  check: ReactNode;
  subchapters: number;
  models: number;
  previewing: boolean;
  /** The preview toggle's id: the keyboard is sent to it while the form is hidden. */
  previewToggleId: string;
  onCancel: () => void;
  onTogglePreview: () => void;
  onSave: (intent: SaveIntent) => void;
  /** "Zrušit publikování", offered on a published chapter to whoever may publish it. */
  onUnpublish: () => void;
}

/** The editor's bar: the chapter's state, cancel and preview, save, publish and unpublish. */
export function EditorActionBar(props: EditorActionBarProps) {
  const { editing, published, saving, previewing, onCancel, onTogglePreview, onSave } = props;
  const { t } = useTranslation('chapters');
  // The question about leaving saves a published chapter as `draft`: its one button waits for that too.
  const mainWaits = saving === 'publish' || (published && saving === 'draft');
  const cancelLabel = props.stayed && !props.dirty ? t('editor.actions.show') : t('editor.actions.cancel');
  const previewLabel = previewing ? t('editor.actions.backToEdit') : t('editor.actions.preview');
  // Not while a save is on its way (ChapterEditor closes an open one).
  const previewWaits = !previewing && saving !== null;
  return (
    <SaveBar
      label={t('editor.actions.label')}
      status={
        <>
          {editing ? (
            <StatusBadge
              tone={published ? 'success' : 'neutral'}
              label={published ? t('list.state.published') : t('list.state.draft')}
            />
          ) : null}
          <span className={styles.barState}>{editing ? t('editor.status.editing') : t('editor.status.new')}</span>
          {props.dirty ? <span className={styles.muted}>· {t('editor.status.dirty')}</span> : null}
        </>
      }
      summary={t('editor.status.summary', { subchapters: props.subchapters, models: props.models })}
      // In the bar, so that it is in sight from wherever "Uložit" was pressed (#764).
      notices={
        <>
          {props.takesLong ? (
            <Notification tone="warning" title={t('common:save.slow.title')}>
              <p>{t('common:save.slow.text')}</p>
            </Notification>
          ) : null}
          {props.notices}
        </>
      }
      check={props.check}
      more={[
        {
          id: 'cancel',
          label: cancelLabel,
          onAction: onCancel,
          control: (
            <Button variant="quiet" onPress={onCancel}>
              {cancelLabel}
            </Button>
          ),
        },
        {
          id: 'preview',
          label: previewLabel,
          onAction: onTogglePreview,
          isDisabled: previewWaits,
          control: (
            <Button
              id={props.previewToggleId}
              variant="secondary"
              aria-pressed={previewing}
              isDisabled={previewWaits}
              onPress={onTogglePreview}
            >
              {previewLabel}
            </Button>
          ),
        },
        ...(published && props.manages
          ? [
              {
                id: 'unpublish',
                label: t('editor.unpublish.open'),
                onAction: props.onUnpublish,
                isDisabled: saving !== null,
                control: (
                  <Button
                    variant="quiet"
                    data-opens="unpublish"
                    isDisabled={saving !== null}
                    onPress={props.onUnpublish}
                  >
                    {t('editor.unpublish.open')}
                  </Button>
                ),
              },
            ]
          : []),
      ]}
    >
      {published ? null : (
        <Button
          variant="secondary"
          data-opens="draft"
          isPending={saving === 'draft'}
          pendingLabel={t('editor.actions.saving')}
          isDisabled={saving !== null && saving !== 'draft'}
          onPress={() => onSave('draft')}
        >
          {t('editor.actions.saveDraft')}
        </Button>
      )}
      {published || props.manages ? (
        <Button
          data-opens="main"
          isPending={mainWaits}
          pendingLabel={t('editor.actions.saving')}
          isDisabled={saving !== null && !mainWaits}
          onPress={() => onSave('publish')}
        >
          {published ? t('editor.actions.savePublished') : t('editor.actions.publish')}
        </Button>
      ) : null}
    </SaveBar>
  );
}
