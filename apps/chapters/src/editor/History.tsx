import { useState, type RefObject } from 'react';
import { failureOutcome, isApiError, isStored, sameContent, type LostSave } from '@mish/api-client';
import {
  getChapter,
  restoreChapterVersion,
  useGetChapterVersion,
  useListChapterVersions,
  type Chapter,
} from '@mish/api-client/chapters';
import type { ChapterContent } from '@mish/content';
import { ContentView } from '@mish/content/react';
import { useFormat, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { useIsOpen } from '@mish/ui/leave-guard';
import { Notification } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { showToast } from '@mish/ui/toast';
import { renderChapterImage, renderImageCredit } from '../common/ChapterImageById';
import { useProblemText } from '../common/problem';
import styles from './Editor.module.css';

// One chunk with the conflict's differences (the history and conflict dialogs load both from here: one remoteEntry hash
// entry, not two).
export { default as ConflictDiff } from './ConflictDiff';

/** CH-042, CH-080: the history holds at most 20 versions and 10 named ones, so one page shows all of them. */
const PAGE_SIZE = 30;

/** #679: a restore without an answer: what the chapter holds once it is stored. */
export type LostRestore = LostSave<Chapter> & { versionNumber: number };

export interface HistoryProps {
  /** The chapter's state: a restore keeps it. */
  state: Chapter['state'];
  /** Held by the editor: it outlives the dialog, for the next try. */
  lostRef: RefObject<LostRestore | undefined>;
  chapterId: string;
  /** The chapter's current version (the restore is sent over it, `?version=`, CH-043). */
  version: number;
  chapterName: string;
  /** The editor has unsaved changes: the confirmation says they are lost. */
  dirty: boolean;
  /** The restore succeeded: the editor starts again from the returned chapter. */
  onRestored: (chapter: Chapter, restoredVersion: number) => void;
  /** 409: the chapter changed meanwhile (the editor's conflict dialog takes over). */
  onConflict: (error: unknown) => void;
  /**
   * The SAVED chapter's subchapter models (the restore works on the saved chapter): the confirmation names those whose
   * heading the version lacks, since the restore drops them and the history cannot bring them back (CH-043, CH-015).
   */
  subchapterModels: readonly SubchapterModelLabel[];
  /** The saved chapter's main areas: the confirmation names those the restore cannot keep (CH-052). */
  mainAreas: readonly MainAreaLabel[];
}

export interface MainAreaLabel {
  /** null = the introduction, which every version has. */
  headingBlockId: string | null;
  /** The row's name: the heading's text, or "the introduction". */
  row: string;
  area: string;
  /** The shown model no longer has the area. */
  lost: boolean;
  /** The model is not read (loading, or the lookup failed): the restore may remove this one too. */
  unchecked: boolean;
}

export interface SubchapterModelLabel {
  headingBlockId: string;
  /** The heading's text in the saved chapter. */
  title: string;
  /** The model's name. */
  model: string;
}

/** Level-1 headings of a content (the subchapters, CH-015), by block id: what the API keeps models for. */
function subchapterHeadings(content: ChapterContent): Set<string> {
  return new Set(
    content.blocks
      .filter((b) => b.type === 'header' && (b.data as { level?: number }).level === 1)
      .map((b) => b.id ?? ''),
  );
}

type Step = { view: 'list' } | { view: 'preview'; version: number } | { view: 'confirm'; version: number };

/**
 * PV-13 (#54, R92): "Historie verzí" of the editor, a lazy chunk opened in its dialog. The list of earlier versions
 * (newest first, who and when), a read-only preview of one (the reader's content renderer, nothing editable) and
 * "Obnovit tuto verzi" behind a confirmation. Only the owner and an admin reach the editor (the API decides anyway,
 * CH-044).
 */
export function History(props: HistoryProps) {
  const { chapterId, version, dirty, onRestored, onConflict, subchapterModels } = props;
  const { t } = useTranslation('chapters');
  const [step, setStep] = useState<Step>({ view: 'list' });
  if (step.view === 'list')
    return <VersionList chapterId={chapterId} onShow={(n) => setStep({ view: 'preview', version: n })} />;
  return (
    <VersionPreview
      chapterId={chapterId}
      versionNumber={step.version}
      currentVersion={version}
      state={props.state}
      lostRef={props.lostRef}
      chapterName={props.chapterName}
      confirming={step.view === 'confirm'}
      dirty={dirty}
      subchapterModels={subchapterModels}
      mainAreas={props.mainAreas}
      onBack={() => setStep({ view: 'list' })}
      onAsk={() => setStep({ view: 'confirm', version: step.version })}
      onCancel={() => setStep({ view: 'preview', version: step.version })}
      onRestored={onRestored}
      onConflict={onConflict}
      backLabel={t('editor.history.back')}
    />
  );
}

function VersionList({ chapterId, onShow }: { chapterId: string; onShow: (version: number) => void }) {
  const { t } = useTranslation('chapters');
  const format = useFormat();
  const problemText = useProblemText();
  const versions = useListChapterVersions(chapterId, { page: 0, size: PAGE_SIZE }, { query: { staleTime: 0 } });
  if (versions.isPending) return <Skeleton label={t('editor.history.loading')} rows={4} />;
  if (versions.isError)
    return <Notification tone="danger" title={t('editor.history.error', { reason: problemText(versions.error) })} />;
  const elements = versions.data.elements;
  return (
    <>
      <p className={styles.muted}>{t('editor.history.note')}</p>
      {elements.length === 0 ? (
        <p>{t('editor.history.empty')}</p>
      ) : (
        <ul className={styles.historyList} aria-label={t('editor.history.list')}>
          {elements.map((v) => {
            const label = t('editor.history.item', {
              version: v.version,
              when: format.dateTime(new Date(v.savedAt)),
              who: v.savedBy.name ?? t('editor.history.unknownAuthor'),
            });
            return (
              <li key={v.version} className={styles.historyItem}>
                <span>
                  <b>{v.name}</b> <span className={styles.muted}>{label}</span>
                </span>
                <Button
                  variant="secondary"
                  aria-label={`${t('editor.history.show')}: ${label}`}
                  onPress={() => onShow(v.version)}
                >
                  {t('editor.history.show')}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

interface PreviewProps {
  chapterId: string;
  versionNumber: number;
  currentVersion: number;
  chapterName: string;
  confirming: boolean;
  dirty: boolean;
  subchapterModels: readonly SubchapterModelLabel[];
  mainAreas: readonly MainAreaLabel[];
  backLabel: string;
  onBack: () => void;
  onAsk: () => void;
  onCancel: () => void;
  onRestored: HistoryProps['onRestored'];
  onConflict: (error: unknown) => void;
  state: HistoryProps['state'];
  lostRef: HistoryProps['lostRef'];
}

function VersionPreview(props: PreviewProps) {
  const { chapterId, versionNumber, currentVersion, confirming, dirty, lostRef } = props;
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  const version = useGetChapterVersion(chapterId, versionNumber);
  const [restoring, setRestoring] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // Also gone with a closed dialog while the editor stays open: the failure is said all the same.
  const isOpen = useIsOpen();

  async function restore() {
    setFailure(null);
    // Offline before anything is sent: nothing reaches the server.
    if (!navigator.onLine) return setFailure(t('editor.history.offline'));
    setRestoring(true);
    const old = version.data;
    const sent: LostRestore | undefined = old && {
      versionNumber,
      version: currentVersion,
      state: props.state,
      holds: (found) => found.name === old.name && sameContent(found.content, old.content),
    };
    /**
     * The chapter, when it holds the restore of this version that was sent without an answer; 'unread' when there was
     * such a try and the chapter cannot be read.
     */
    const restoredNow = async () => {
      const lost = lostRef.current;
      if (lost?.versionNumber !== versionNumber) return undefined;
      // eslint-disable-next-line mish/no-dropped-rejection -- no answer is the 'unread' below
      const found = await getChapter(chapterId).catch(() => undefined);
      if (!found) return 'unread';
      return isStored(found, lost) ? found : undefined;
    };
    const done = (chapter: Chapter) => {
      lostRef.current = undefined;
      props.onRestored(chapter, versionNumber);
    };
    try {
      done(await restoreChapterVersion(chapterId, versionNumber, { version: currentVersion }));
    } catch (error) {
      const outcome = failureOutcome(error);
      if (outcome === 'unanswered') lostRef.current = sent;
      const conflicted = isApiError(error) && error.code === 'VERSION_CONFLICT';
      // #679: a lost answer, or a conflict that may be with the restore itself: the chapter is read.
      const found = outcome === 'unanswered' || conflicted ? await restoredNow() : undefined;
      if (found && found !== 'unread') return done(found);
      // Nothing is known: without an answer, or a conflict that may be with the lost try and nothing can be read.
      const unknown = outcome === 'unanswered' || (conflicted && found === 'unread');
      if (!isOpen()) {
        const title = unknown ? t('editor.left.restoreUnknown') : t('editor.left.notRestored');
        if (outcome) showToast({ tone: 'warning', title, description: props.chapterName });
        return;
      }
      setRestoring(false);
      if (unknown) setFailure(t('editor.history.unknown'));
      else if (conflicted) props.onConflict(error);
      else setFailure(t('editor.history.failed', { reason: problemText(error) }));
    }
  }

  return (
    <>
      <div>
        <Button variant="quiet" onPress={props.onBack}>
          {props.backLabel}
        </Button>
      </div>
      {version.isPending ? (
        <Skeleton label={t('editor.history.previewLoading')} rows={6} variant="text" />
      ) : version.isError ? (
        <Notification tone="danger" title={t('editor.history.previewError', { reason: problemText(version.error) })} />
      ) : (
        <>
          <h3 className={styles.panelTitle}>
            {t('editor.history.previewTitle', { version: versionNumber, name: version.data.name })}
          </h3>
          {/* Read only: the reader's renderer, no editor. A region the keyboard can scroll. */}
          <section
            className={styles.historyPreview}
            aria-label={t('editor.history.previewTitle', { version: versionNumber, name: version.data.name })}
            tabIndex={0}
          >
            <ContentView
              content={version.data.content as ChapterContent}
              renderImage={renderChapterImage}
              renderImageCredit={renderImageCredit}
              topHeadingLevel={3}
            />
          </section>
          {failure ? (
            <p role="alert" className={styles.refusal}>
              {failure}
            </p>
          ) : null}
          {confirming ? (
            <div role="group" aria-labelledby={`restore-${versionNumber}`}>
              <Notification tone="warning" title={t('editor.history.confirmTitle', { version: versionNumber })}>
                <span id={`restore-${versionNumber}`}>
                  {t('editor.history.confirmText', { version: versionNumber })}
                  {dirty ? ` ${t('editor.history.confirmUnsaved')}` : ''}
                </span>
                <DroppedModels
                  versionNumber={versionNumber}
                  content={version.data.content as ChapterContent}
                  subchapterModels={props.subchapterModels}
                />
                <DroppedAreas
                  versionNumber={versionNumber}
                  content={version.data.content as ChapterContent}
                  mainAreas={props.mainAreas}
                />
              </Notification>
              <div className={styles.actionButtons}>
                <Button variant="secondary" onPress={props.onCancel} isDisabled={restoring}>
                  {t('editor.history.cancel')}
                </Button>
                <Button isPending={restoring} pendingLabel={t('editor.actions.saving')} onPress={() => void restore()}>
                  {t('editor.history.confirm')}
                </Button>
              </div>
            </div>
          ) : (
            <div className={styles.actionButtons}>
              <Button onPress={props.onAsk}>{t('editor.history.restore')}</Button>
            </div>
          )}
        </>
      )}
    </>
  );
}

/** CH-043: the subchapter models the restore removes (their heading is not in the version), by heading and model. */
function DroppedModels({
  versionNumber,
  content,
  subchapterModels,
}: {
  versionNumber: number;
  content: ChapterContent;
  subchapterModels: readonly SubchapterModelLabel[];
}) {
  const { t } = useTranslation('chapters');
  const headings = subchapterHeadings(content);
  const dropped = subchapterModels.filter((s) => !headings.has(s.headingBlockId));
  if (dropped.length === 0) return null;
  const text = t('editor.history.confirmModels', { count: dropped.length, version: versionNumber });
  return (
    <>
      <p>{text}</p>
      <ul className={styles.dialogList} aria-label={text}>
        {dropped.map((s) => (
          <li key={s.headingBlockId}>{t('editor.history.confirmModel', { title: s.title, model: s.model })}</li>
        ))}
      </ul>
    </>
  );
}

/** CH-052: the main areas the restore removes (their heading is not in the version, or the model lost them). */
function DroppedAreas({
  versionNumber,
  content,
  mainAreas,
}: {
  versionNumber: number;
  content: ChapterContent;
  mainAreas: readonly MainAreaLabel[];
}) {
  const { t } = useTranslation('chapters');
  const headings = subchapterHeadings(content);
  const dropped = mainAreas.filter((a) => a.lost || (a.headingBlockId !== null && !headings.has(a.headingBlockId)));
  const unchecked = mainAreas.some((a) => a.unchecked && !dropped.includes(a));
  const text = t('editor.history.confirmAreas', { count: dropped.length, version: versionNumber });
  return (
    <>
      {dropped.length > 0 ? (
        <>
          <p>{text}</p>
          <ul className={styles.dialogList} aria-label={text}>
            {dropped.map((a) => (
              <li key={a.headingBlockId ?? ''}>{t('editor.history.confirmArea', { row: a.row, area: a.area })}</li>
            ))}
          </ul>
        </>
      ) : null}
      {unchecked ? <p>{t('editor.history.areasUnchecked')}</p> : null}
    </>
  );
}
