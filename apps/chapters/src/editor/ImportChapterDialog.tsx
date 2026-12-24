import type { Chapter } from '@mish/api-client/chapters';
import { LazySection } from '@mish/ui/notification';
// PV-12 (#52, R93): "Importovat z Moodle" into this chapter opens the listing's import dialog with the chapter as the
// target, through the listing's own lazy import: the same chunk, no new one.
import { MoodleImportDialog } from '../import/ImportAction';

export interface ImportChapterDialogProps {
  /** The stored chapter the import is written into. */
  chapterId: string;
  chapter: Chapter;
  dirty: boolean;
  onClose: () => void;
  /** The import was written into the chapter `id`. */
  onImported: (id: string) => void;
}

/** "Importovat z Moodle" into the chapter being edited; rendered only while open. */
export function ImportChapterDialog({ chapterId, chapter, dirty, onClose, onImported }: ImportChapterDialogProps) {
  return (
    <LazySection onClose={onClose} fallback={null}>
      <MoodleImportDialog
        target={{ chapterId, version: chapter.version ?? 1, name: chapter.name ?? '', dirty }}
        onClose={onClose}
        onImported={onImported}
        onOpenEditor={(id) => {
          onClose();
          onImported(id);
        }}
      />
    </LazySection>
  );
}
