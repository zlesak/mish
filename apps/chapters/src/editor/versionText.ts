import type { ChapterVersionChanges, ChapterVersionSummary } from '@mish/api-client/chapters';
import { useTranslation } from '@mish/i18n';

/** The words a version is said with, in the list and in the choice of the two compared. */
export function useVersionText(current: number) {
  const { t } = useTranslation('chapters');
  return {
    name: (v: ChapterVersionSummary) =>
      v.label ??
      (v.version === current ? t('editor.history.current') : t('editor.history.version', { version: v.version })),
    who: (v: ChapterVersionSummary) => v.savedBy.name ?? t('editor.history.unknownAuthor'),
    /** CH-079: how much a save changed; "asi" where the words were not all compared. */
    changes: (c: ChapterVersionChanges) => {
      const text = t('editor.history.changes', {
        changes: c.changes,
        subchapters: c.subchapters,
        added: c.wordsAdded,
        removed: c.wordsRemoved,
      });
      return c.wordsApproximate ? t('editor.history.approximate', { text }) : text;
    },
  };
}
