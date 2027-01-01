import { unfinishedDates } from '@mish/access';
import type { PublishAccess as PublishAccessBody } from '@mish/api-client/chapters';
import type { ChapterContent } from '@mish/content';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { LazySection, lazyRetry, LazyDialog } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import {
  PUBLISH_FROM_ID,
  PUBLISH_TO_ID,
  publishAccess,
  type ChapterReaders,
  type ChoiceProblem,
  type PublishChoice,
} from '../access/publish-choice';
import type { EditorFinding } from './findings';
import styles from './Editor.module.css';

// "Komu kapitolu zpřístupnit" (#248): the pickers and date fields load with the publish dialog of a draft.
const PublishAccess = lazyRetry(() => import('../access/PublishAccess'));

export interface PublishDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** A published chapter keeps its readers: the dialog only asks about the warnings. */
  published: boolean;
  chapterId: string | undefined;
  /** The last document the check accepted; null while it accepts none. */
  content: ChapterContent | null;
  warnings: readonly EditorFinding[];
  sentence: (finding: EditorFinding) => string;
  /** Who a draft is published for, what is wrong with it and why the last publish was refused. */
  choice: PublishChoice;
  choiceProblem: ChoiceProblem | null;
  refusal: string | null;
  /** The chapter's access; null while a draft's dialog must not be confirmed. */
  readers: ChapterReaders | null;
  onChoiceChange: (choice: PublishChoice) => void;
  onChoiceProblem: (problem: ChoiceProblem) => void;
  onReadersChange: (readers: ChapterReaders | null) => void;
  /** `toNobody`: no student reads the chapter after this publish. */
  onPublish: (content: ChapterContent, access?: PublishAccessBody, toNobody?: boolean) => void;
}

/** "Publikovat": the warnings asked about, and for a draft who reads it (#248, CRS-023). */
export function PublishDialog(props: PublishDialogProps) {
  const { published, warnings, sentence, choice, refusal, readers } = props;
  const { t } = useTranslation('chapters');
  return (
    <LazyDialog
      isOpen={props.isOpen}
      onOpenChange={(isOpen) => !isOpen && props.onClose()}
      // A draft's dialog is a form (who reads it); a published chapter's only asks about the warnings.
      role={published ? 'alertdialog' : 'dialog'}
      // Warnings are heard on opening also above the form of a draft, which stays out of the description.
      described={published || warnings.length > 0}
      title={warnings.length > 0 ? t('editor.publishDialog.title') : t('editor.publishDialog.titlePlain')}
      closeLabel={t('editor.publishDialog.close')}
      actions={(close) => (
        <>
          <Button variant="secondary" onPress={close}>
            {t('editor.publishDialog.back')}
          </Button>
          <Button
            isDisabled={!published && !readers}
            onPress={() => {
              if (!props.content) return;
              // A published chapter keeps its grants. A draft always goes out saying who reads it (#248), never
              // without `access`.
              if (published) return props.onPublish(props.content);
              if (!readers) return;
              const half = unfinishedDates([PUBLISH_FROM_ID, PUBLISH_TO_ID]);
              if (half[0]) {
                half[0].focus();
                return props.onChoiceProblem(
                  half.length > 1
                    ? 'unfinished-both'
                    : half[0].id === PUBLISH_FROM_ID
                      ? 'unfinished-from'
                      : 'unfinished-to',
                );
              }
              const chosen = publishAccess(choice, readers);
              if (!chosen.ok) return props.onChoiceProblem(chosen.problem);
              const { access } = chosen;
              const days = access.audience === 'selected' ? access : null;
              const now = new Date().toISOString();
              // Nobody reads it after this: nothing applies now, and nothing added does.
              const toNobody =
                readers.nobody &&
                (access.audience === 'existing' ||
                  Boolean((days?.validFrom && days.validFrom > now) || (days?.validTo && days.validTo < now)));
              props.onPublish(props.content, access, toNobody);
            }}
          >
            {warnings.length > 0 ? t('editor.publishDialog.confirm') : t('editor.publishDialog.confirmPlain')}
          </Button>
        </>
      )}
    >
      {/* The count is said even where the list is too long to be read with it (#681). */}
      {warnings.length > 0 ? <p>{t('editor.publishDialog.warnings', { count: warnings.length })}</p> : null}
      {warnings.length > 0 ? (
        <ul className={styles.dialogList}>
          {warnings.map((f) => (
            <li key={`${f.code}-${f.blockId ?? ''}-${JSON.stringify(f.params ?? {})}`}>{sentence(f)}</li>
          ))}
        </ul>
      ) : null}
      <p>{t('editor.publishDialog.published')}</p>
      {published ? null : (
        <LazySection fallback={<Skeleton label={t('editor.publishDialog.titlePlain')} rows={3} />}>
          {refusal ? (
            <p role="alert" className={styles.refusal}>
              {refusal}
            </p>
          ) : null}
          <PublishAccess
            chapterId={props.chapterId}
            value={choice}
            onChange={props.onChoiceChange}
            problem={props.choiceProblem}
            onReadersChange={props.onReadersChange}
          />
        </LazySection>
      )}
    </LazyDialog>
  );
}
