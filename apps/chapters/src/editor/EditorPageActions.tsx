import { useFlag } from '@mish/flags/web';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';

export interface EditorPageActionsProps {
  /** The page with the versions stands over the editor (CH-081): only the way back. */
  versionsOpen: boolean;
  onBackToEdit: () => void;
  /** Not while a save or a restore is on its way: its end may leave the editor or start it again. */
  historyDisabled: boolean;
  restoring: boolean;
  /** The owner and an admin; a co-author does not delete. */
  manages: boolean;
  onHistory: () => void;
  onImport: () => void;
  onDelete: () => void;
}

/** The buttons of a stored chapter's editor page. */
export function EditorPageActions(props: EditorPageActionsProps) {
  const { t } = useTranslation('chapters');
  const moodleImport = useFlag('chapters.moodle-import');
  if (props.versionsOpen)
    return (
      // Keyed: the pressed button must not live on as "Historie verzí".
      <Button key="back" variant="secondary" onPress={props.onBackToEdit}>
        {t('editor.actions.backToEdit')}
      </Button>
    );
  return (
    <>
      <Button variant="quiet" data-opens="history" isDisabled={props.historyDisabled} onPress={props.onHistory}>
        {t('editor.actions.history')}
      </Button>
      {moodleImport ? (
        <Button variant="quiet" data-opens="import" isDisabled={props.restoring} onPress={props.onImport}>
          {t('import.open')}
        </Button>
      ) : null}
      {props.manages ? (
        <Button variant="quiet" data-opens="delete" isDisabled={props.restoring} onPress={props.onDelete}>
          {t('editor.actions.delete')}
        </Button>
      ) : null}
    </>
  );
}
