import type { Chapter } from '@mish/api-client/chapters';
import { useListQuizzes, type QuickQuizPage } from '@mish/api-client/quizzes';
import { useTranslation } from '@mish/i18n';
import { DeleteDialog } from '@mish/remote-kit/delete-dialog';
import styles from './Editor.module.css';

/** The delete dialog names at most this many linked quizzes, then "a N dalších". */
const QUIZZES_NAMED = 10;

export interface DeleteChapterDialogProps {
  isOpen: boolean;
  onClose: () => void;
  chapter: Chapter | undefined;
  /** The delete is on its way. */
  isPending: boolean;
  onConfirm: () => void;
}

/** "Smazat kapitolu": what goes and what stays. Stays mounted while closed, so its list is kept. */
export function DeleteChapterDialog({ isOpen, onClose, chapter, isPending, onConfirm }: DeleteChapterDialogProps) {
  const { t } = useTranslation('chapters');
  // CH-009 (PV-13): the delete dialog names the quizzes that detach from the chapter (they stay), asked when it opens.
  const linkedQuizzes = useListQuizzes(
    { chapterId: chapter?.id ? [chapter.id] : [], page: 0, size: QUIZZES_NAMED, sortBy: 'name', sortDir: 'asc' },
    { query: { enabled: isOpen && Boolean(chapter?.id) } },
  );
  return (
    <DeleteDialog
      isOpen={isOpen}
      onClose={onClose}
      title={t('editor.deleteDialog.title', { name: chapter?.name ?? '' })}
      confirmLabel={t('editor.deleteDialog.confirm')}
      isPending={isPending}
      onConfirm={onConfirm}
      goes={[
        t('editor.deleteDialog.goes.text'),
        t('editor.deleteDialog.goes.access'),
        t('editor.deleteDialog.goes.courses'),
      ]}
      stays={[t('editor.deleteDialog.stays.models'), t('editor.deleteDialog.stays.results')]}
    >
      <LinkedQuizzes page={linkedQuizzes.data} failed={linkedQuizzes.isError} />
    </DeleteDialog>
  );
}

/**
 * CH-009 in the delete dialog (PV-13): the quizzes linked to the chapter by name ("odpojí se, zůstanou"); nothing while
 * they load or when there are none; a failed list still says what happens to them.
 */
function LinkedQuizzes({ page, failed }: { page: QuickQuizPage | undefined; failed: boolean }) {
  const { t } = useTranslation('chapters');
  if (failed) return <p>{t('editor.deleteDialog.quizzesUnknown')}</p>;
  const elements = page?.elements ?? [];
  const total = page?.total ?? 0;
  if (elements.length === 0) return null;
  return (
    <>
      <p>{t('editor.deleteDialog.quizzes', { count: total })}</p>
      <ul className={styles.dialogList}>
        {elements.map((quiz) => (
          <li key={quiz.id}>{quiz.name}</li>
        ))}
        {total > elements.length ? (
          <li>{t('editor.deleteDialog.quizzesMore', { count: total - elements.length })}</li>
        ) : null}
      </ul>
    </>
  );
}
