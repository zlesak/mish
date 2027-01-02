// What the editor says about a write that did not go through: in the save bar a failed publish of the saved chapter, what
// blocks the save and what the last save failed with; at the top of the page, by its button, why deleting failed.
import { useCallback, useEffect, useState, type ReactNode, type RefObject } from 'react';
import { isApiError, isServerFault } from '@mish/api-client';
import { Link } from 'react-router';
import { useTranslation } from '@mish/i18n';
import { FindingList, type CheckItem } from '@mish/ui/check-panel';
import { Notification } from '@mish/ui/notification';
import { revealNotice } from '@mish/ui/save-bar';
import type { PublishFailure } from '../access/publish-choice';
import { useProblemText } from '../common/problem';
import type { SaveFailure } from './saveState';
import styles from './Editor.module.css';

/** 413 on save: the request was over the limit (the gateway's answer, whatever its code): the chapter is too large. */
const tooLargeOnSave = (error: unknown) => isApiError(error) && error.status === 413;
/**
 * 403 on saving a stored chapter: the right to edit it is gone (ADR 0010 R106, T-B7-15: a co-author whose right was
 * taken away, or a chapter that changed hands). The form keeps the text, so the sentence says so.
 */
const forbiddenOnSave = (error: unknown) => isApiError(error) && error.status === 403;

/**
 * A notice of the bar that takes the focus. In a low window it is no taller than leaves room for the buttons under it
 * (Editor.module.css), and while its text scrolls in it the keyboard can reach it again.
 */
function FocusedNotice({ boxRef, children }: { boxRef: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [scrolls, setScrolls] = useState(false);
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      boxRef.current = node;
      setBox(node);
    },
    [boxRef],
  );
  useEffect(() => {
    if (!box || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => setScrolls(box.scrollHeight > box.clientHeight + 1));
    // The box for its height, what it holds for a text that grows in a box already as tall as it may be.
    observer.observe(box);
    observer.observe(box.firstElementChild!);
    return () => observer.disconnect();
  }, [box]);
  return (
    <div ref={attach} tabIndex={scrolls ? 0 : -1} className={styles.blocked}>
      {children}
    </div>
  );
}

/**
 * The failure of deleting stands by its button, away from the save bar: the page shows it, unless the author has gone on
 * to a field meanwhile (#638: the focus stays where it is).
 */
function showDeleteFailure(node: HTMLDivElement | null): void {
  if (!node) return;
  // After the dialog has closed and the focus is back on the button (useFailureFocus runs in an effect).
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (node.isConnected && !document.activeElement?.closest('input,textarea,select,[contenteditable="true"]'))
        node.scrollIntoView?.({ block: 'nearest' });
    }),
  );
}

export function DeleteFailure({ failure }: { failure: SaveFailure | null }) {
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  if (!failure || failure.of === 'save') return null;
  const unknown = failure.of === 'delete-unknown';
  return (
    <div ref={showDeleteFailure}>
      <Notification tone="danger" title={unknown ? t('editor.left.deleteUnknown') : t('editor.deleteFailed')}>
        {unknown ? t('editor.deleteUnknown.text') : problemText(failure.error)}
      </Notification>
    </div>
  );
}

export interface SaveNoticesProps {
  editing: boolean;
  publishFailure: PublishFailure | undefined;
  blocked: boolean;
  /** Pictures a press lost, so it sent nothing. */
  picturesLost: number;
  /** What blocks the save, each with its way to the place. */
  findings: readonly CheckItem[];
  failure: SaveFailure | null;
  publishFailedRef: RefObject<HTMLDivElement | null>;
  blockedRef: RefObject<HTMLDivElement | null>;
}

export function SaveNotices(props: SaveNoticesProps) {
  const { editing, publishFailure, blocked, picturesLost, findings, failure, publishFailedRef, blockedRef } = props;
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  const saveError = failure?.error ?? null;
  const failedDelete = failure !== null && failure.of !== 'save';
  const saveCode = isApiError(saveError) ? saveError.code : '';
  const saveUnknown = saveCode === 'SAVE_UNKNOWN';
  const createProblem =
    saveCode === 'CREATE_UNKNOWN'
      ? t('editor.createUnknown.text')
      : saveCode === 'CREATE_STALE'
        ? t('editor.createStale.text')
        : undefined;
  return (
    <>
      {publishFailure ? (
        <FocusedNotice boxRef={publishFailedRef}>
          {/* Focused instead of announced: as an alert it would be read a second time. */}
          <Notification tone="warning" live="off" title={t('editor.publishFailed.title')}>
            {publishFailure.problem ?? t('editor.publishFailed.text')}
            {publishFailure.models ? (
              <ul>
                {publishFailure.models.map(({ id, name }) => (
                  <li key={id}>
                    <Link to={`/models/${id}`}>{name || t('editor.models.unknown')}</Link>
                  </li>
                ))}
              </ul>
            ) : null}
          </Notification>
        </FocusedNotice>
      ) : null}

      {picturesLost > 0 ? (
        <FocusedNotice boxRef={blockedRef}>
          <Notification tone="danger" title={t('editor.picturesLost.title')}>
            {t('editor.picturesLost.text', { count: picturesLost })}
          </Notification>
        </FocusedNotice>
      ) : null}

      {/* #638: a delete that failed after a refused save is said too; what refused the save still holds. */}
      {blocked && (findings.length > 0 || (saveError && !failedDelete)) ? (
        <FocusedNotice boxRef={blockedRef}>
          <Notification tone="danger" title={t('editor.blocked.title')}>
            {findings.length > 0 ? <FindingList items={findings} /> : t('editor.blocked.text')}
          </Notification>
        </FocusedNotice>
      ) : null}
      {saveError && !blocked && !failedDelete ? (
        <div ref={revealNotice}>
          <Notification
            tone="danger"
            title={saveUnknown || saveCode === 'CREATE_UNKNOWN' ? t('editor.left.saveUnknown') : t('editor.saveFailed')}
          >
            {createProblem
              ? createProblem
              : saveUnknown
                ? isServerFault(saveError)
                  ? t('common:saveServerFault')
                  : t('editor.saveUnknown.text')
                : isApiError(saveError) && saveError.code === 'NOT_SAVED'
                  ? t('editor.notSaved.text')
                  : tooLargeOnSave(saveError)
                    ? t('editor.findings.DOCUMENT_TOO_LARGE')
                    : editing && forbiddenOnSave(saveError)
                      ? t('editor.saveForbidden')
                      : problemText(saveError)}
          </Notification>
        </div>
      ) : null}
    </>
  );
}
