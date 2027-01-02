import { useState, type RefObject } from 'react';
import { failureOutcome, isApiError, isStored, sameContent, type LostSave } from '@mish/api-client';
import { getChapter, restoreChapterVersion, useGetChapterVersion, type Chapter } from '@mish/api-client/chapters';
import type { ChapterContent } from '@mish/content';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { useIsOpen } from '@mish/ui/leave-guard';
import { Notification } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from '../common/problem';
import styles from './Editor.module.css';

/** #679: a restore without an answer: what the chapter holds once it is stored. */
export type LostRestore = LostSave<Chapter> & { versionNumber: number };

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

export interface VersionRestoreProps {
  chapterId: string;
  versionNumber: number;
  /** The chapter's current version (the restore is sent over it, `?version=`, CH-043). */
  currentVersion: number;
  /** The chapter's state: a restore keeps it. */
  state: Chapter['state'];
  chapterName: string;
  /** The editor has unsaved changes: the confirmation says they are lost. */
  dirty: boolean;
  /**
   * The SAVED chapter's subchapter models (the restore works on the saved chapter): the confirmation names those whose
   * heading the version lacks, since the restore drops them and the history cannot bring them back (CH-043, CH-015).
   */
  subchapterModels: readonly SubchapterModelLabel[];
  /** The saved chapter's main areas: the confirmation names those the restore cannot keep (CH-052). */
  mainAreas: readonly MainAreaLabel[];
  /** Held by the editor: it outlives the page, for the next try. */
  lostRef: RefObject<LostRestore | undefined>;
  /** The restore succeeded: the editor starts again from the returned chapter. */
  onRestored: (chapter: Chapter, restoredVersion: number) => void;
  /** 409: the chapter changed meanwhile (the editor's conflict dialog takes over). */
  onConflict: (error: unknown) => void;
  /** The restore was sent, or has ended: meanwhile the editor takes no typing. */
  onPending?: (pending: boolean) => void;
}

/** Level-1 headings of a content (the subchapters, CH-015), by block id: what the API keeps models for. */
function subchapterHeadings(content: ChapterContent): Set<string> {
  return new Set(
    content.blocks
      .filter((b) => b.type === 'header' && (b.data as { level?: number }).level === 1)
      .map((b) => b.id ?? ''),
  );
}

/** CH-043: "Obnovit celou verzi" behind a confirmation. */
export function VersionRestore(props: VersionRestoreProps) {
  const { chapterId, versionNumber, currentVersion, dirty, lostRef } = props;
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  const [confirming, setConfirming] = useState(false);
  /** Once asked, the button that asks gets the keyboard back after "Zrušit". */
  const [asked, setAsked] = useState(false);
  const version = useGetChapterVersion(chapterId, versionNumber, { query: { enabled: confirming } });
  const [restoring, setRestoring] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // Also gone with a page left while the editor stays: the failure is said all the same.
  const isOpen = useIsOpen();

  async function restore() {
    setFailure(null);
    // Offline before anything is sent: nothing reaches the server.
    if (!navigator.onLine) return setFailure(t('editor.history.offline'));
    setRestoring(true);
    props.onPending?.(true);
    await send().finally(() => props.onPending?.(false));
  }

  async function send() {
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

  const titleId = `restore-${versionNumber}`;
  if (!confirming)
    return (
      <div className={styles.actionButtons}>
        <Button
          variant="secondary"
          data-opens="restore"
          autoFocus={asked}
          onPress={() => (setAsked(true), setConfirming(true))}
        >
          {t('editor.history.restore', { version: versionNumber })}
        </Button>
      </div>
    );
  return (
    <div role="group" aria-labelledby={titleId}>
      {failure ? (
        <p role="alert" className={styles.refusal}>
          {failure}
        </p>
      ) : null}
      {version.data ? null : version.isError ? (
        <Notification
          tone="danger"
          title={t('editor.history.compareError', { reason: problemText(version.error) })}
          action={
            <Button variant="secondary" onPress={() => void version.refetch()}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : version.fetchStatus === 'paused' ? (
        <Notification tone="warning" title={t('editor.history.offline')} />
      ) : (
        <Skeleton label={t('editor.history.compareLoading')} rows={2} variant="text" />
      )}
      <Notification tone="warning" title={t('editor.history.confirmTitle', { version: versionNumber })}>
        <span id={titleId}>
          {t('editor.history.confirmText', { version: versionNumber })}
          {dirty ? ` ${t('editor.history.confirmUnsaved')}` : ''}
        </span>
        {version.data ? (
          <>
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
          </>
        ) : null}
      </Notification>
      <div className={styles.actionButtons}>
        <Button variant="secondary" autoFocus onPress={() => setConfirming(false)} isDisabled={restoring}>
          {t('editor.history.cancel')}
        </Button>
        <Button
          data-opens="restore"
          isDisabled={!version.data}
          isPending={restoring}
          pendingLabel={t('editor.actions.saving')}
          onPress={() => void restore()}
        >
          {t('editor.history.confirm')}
        </Button>
      </div>
    </div>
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
