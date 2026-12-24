import type { ComponentProps, RefObject } from 'react';
import type { Chapter } from '@mish/api-client/chapters';
import { useTranslation } from '@mish/i18n';
import { LazySection, lazyRetry, LazyDialog } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import type { LostRestore } from './History';

// PV-13 (#54): the version history and the conflict's differences load when the teacher asks for them, as ONE chunk
// (History.tsx re-exports ConflictDiff): every chunk costs the chapters remoteEntry a hash entry, and it has ~160 B left.
// Neither the editor's first load nor the entry grows.
const History = lazyRetry(() => import('./History').then((module) => ({ default: module.History })));

type HistoryProps = ComponentProps<typeof History>;

export interface HistoryDialogProps extends Pick<
  HistoryProps,
  'dirty' | 'onRestored' | 'onConflict' | 'subchapterModels' | 'mainAreas'
> {
  isOpen: boolean;
  onClose: () => void;
  /** The stored chapter. */
  chapterId: string;
  chapter: Chapter;
  /** Outlives the dialog: a restore whose answer was lost. */
  lostRef: RefObject<LostRestore | undefined>;
}

/** "Historie verzí" (PV-13). */
export function HistoryDialog(props: HistoryDialogProps) {
  const { chapter } = props;
  const { t } = useTranslation('chapters');
  return (
    <LazyDialog
      isOpen={props.isOpen}
      onOpenChange={(isOpen) => !isOpen && props.onClose()}
      title={t('editor.history.title')}
      closeLabel={t('editor.history.close')}
    >
      <LazySection fallback={<Skeleton label={t('editor.history.loading')} rows={4} />}>
        <History
          chapterId={props.chapterId}
          version={chapter.version ?? 1}
          state={chapter.state}
          lostRef={props.lostRef}
          chapterName={chapter.name ?? ''}
          dirty={props.dirty}
          onRestored={props.onRestored}
          onConflict={props.onConflict}
          subchapterModels={props.subchapterModels}
          mainAreas={props.mainAreas}
        />
      </LazySection>
    </LazyDialog>
  );
}
