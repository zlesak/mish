import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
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
  /** What is on its way to the server. */
  saving: SaveIntent | 'delete' | null;
  subchapters: number;
  models: number;
  previewing: boolean;
  /** The preview toggle's id: the keyboard is sent to it while the form is hidden. */
  previewToggleId: string;
  onCancel: () => void;
  onTogglePreview: () => void;
  onSave: (intent: SaveIntent) => void;
}

/** The editor's bar: the chapter's state, cancel and preview, save and publish. */
export function EditorActionBar(props: EditorActionBarProps) {
  const { editing, published, saving, previewing, onCancel, onTogglePreview, onSave } = props;
  const { t } = useTranslation('chapters');
  const previewLabel = previewing ? t('editor.actions.backToEdit') : t('editor.actions.preview');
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
          <span>{editing ? t('editor.status.editing') : t('editor.status.new')}</span>
          {props.dirty ? <span className={styles.muted}>· {t('editor.status.dirty')}</span> : null}
        </>
      }
      summary={t('editor.status.summary', { subchapters: props.subchapters, models: props.models })}
      more={[
        {
          id: 'cancel',
          label: t('editor.actions.cancel'),
          onAction: onCancel,
          control: (
            <Button variant="quiet" onPress={onCancel}>
              {t('editor.actions.cancel')}
            </Button>
          ),
        },
        {
          id: 'preview',
          label: previewLabel,
          onAction: onTogglePreview,
          control: (
            <Button id={props.previewToggleId} variant="secondary" aria-pressed={previewing} onPress={onTogglePreview}>
              {previewLabel}
            </Button>
          ),
        },
      ]}
    >
      {published ? null : (
        <Button
          variant="secondary"
          data-opens="draft"
          isPending={saving === 'draft'}
          pendingLabel={t('editor.actions.saving')}
          isDisabled={saving !== null}
          onPress={() => onSave('draft')}
        >
          {t('editor.actions.saveDraft')}
        </Button>
      )}
      {published || props.manages ? (
        <Button
          data-opens="main"
          isPending={saving === 'publish'}
          pendingLabel={t('editor.actions.saving')}
          isDisabled={saving !== null}
          onPress={() => onSave('publish')}
        >
          {published ? t('editor.actions.savePublished') : t('editor.actions.publish')}
        </Button>
      ) : null}
    </SaveBar>
  );
}
