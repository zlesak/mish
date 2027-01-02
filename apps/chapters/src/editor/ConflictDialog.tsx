import type { ChapterContent } from '@mish/content';
import { type SavedBy } from '@mish/api-client';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { LazySection, lazyRetry, LazyDialog } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';

// PV-13 (#54): the differences load when the teacher asks for them, in the chunk of the page with the versions.
const ConflictDiff = lazyRetry(() => import('./VersionsPage').then((module) => ({ default: module.ConflictDiff })));

export interface ConflictDialogProps {
  isOpen: boolean;
  /** Keeps what is typed and goes back to the editor. */
  onClose: () => void;
  /** Reads the stored chapter again (the dialog is closed first). */
  onReload: () => void;
  /**
   * The conflict is about a publish of the saved chapter: someone else changed it since, or its result is unknown.
   * Null: about a save or a delete.
   */
  unsettled: { unknown: boolean } | null;
  /** Who saved meanwhile; absent where the server does not say. */
  by?: SavedBy | undefined;
  /** Nothing was sent: after an unknown publish the chapter turned out to be published or changed. */
  moved: boolean;
  /** The unsaved text is stored in the browser. */
  kept: boolean;
  dirty: boolean;
  chapterId: string | undefined;
  /** The document of the form, compared with the stored one. */
  mine: ChapterContent;
  showDiff: boolean;
  onShowDiff: (shown: boolean) => void;
}

/** "Kapitola se mezitím změnila" (CH-023), and the publish whose result is unknown. */
export function ConflictDialog(props: ConflictDialogProps) {
  const { unsettled, kept, chapterId, showDiff, onClose, onReload } = props;
  const { t } = useTranslation('chapters');
  const by = { who: 'other', name: '', ...props.by };
  return (
    <LazyDialog
      isOpen={props.isOpen}
      onOpenChange={(isOpen) => !isOpen && onClose()}
      role="alertdialog"
      title={unsettled?.unknown ? t('editor.publishUnknown.title') : t('editor.conflict.title')}
      closeLabel={t('editor.conflict.close')}
      actions={(close) => (
        <>
          <Button variant="secondary" onPress={close}>
            {t('editor.conflict.back')}
          </Button>
          <Button
            onPress={() => {
              onClose();
              onReload();
            }}
          >
            {t('editor.conflict.reload')}
          </Button>
        </>
      )}
    >
      {unsettled ? (
        <p>{unsettled.unknown ? t('editor.publishUnknown.text') : t('editor.publishConflict.text', by)}</p>
      ) : (
        <>
          <p>{props.moved ? t('editor.conflict.movedText') : t('editor.conflict.text', by)}</p>
          {kept || props.dirty ? <p>{kept ? t('editor.conflict.reloadNote') : t('editor.conflict.lostNote')}</p> : null}
        </>
      )}
      {chapterId ? (
        <div>
          <Button variant="secondary" aria-expanded={showDiff} onPress={() => props.onShowDiff(!showDiff)}>
            {showDiff ? t('editor.conflict.hideDiff') : t('editor.conflict.showDiff')}
          </Button>
        </div>
      ) : null}
      {showDiff && chapterId ? (
        <LazySection fallback={<Skeleton label={t('editor.conflict.diff.loading')} rows={3} variant="text" />}>
          <ConflictDiff chapterId={chapterId} mine={props.mine} />
        </LazySection>
      ) : null}
    </LazyDialog>
  );
}
