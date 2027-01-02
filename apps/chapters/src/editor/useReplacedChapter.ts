// A write of the chapter from its own editor that is not a save of the form: a Moodle import into it, a version
// restored (the editor then starts again from the new version), or its publication taken back.
import type { RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { editorQueryKey } from '@mish/api-client';
import { getGetChapterQueryKey, getListChaptersQueryKey, type Chapter } from '@mish/api-client/chapters';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { showToast } from '@mish/ui/toast';
import { invalidateCopies } from './chapterCopies';

export interface ReplacedChapterInput {
  events: RemoteAppProps['events'];
  guard: { isOpen: () => boolean };
  localDraft: { clear: (options: { offered: boolean }) => void };
  /** The editor goes on over a new version of the chapter, its unsaved changes kept. */
  onStay: (saved: Chapter) => void;
  reload: () => Promise<boolean>;
  openerRef: RefObject<string | undefined> | undefined;
  /** Leaves the page with the versions. */
  close: () => void;
}

export function useReplacedChapter(input: ReplacedChapterInput) {
  const { events, guard, localDraft, onStay, reload, openerRef, close } = input;
  const { t } = useTranslation('chapters');
  const queryClient = useQueryClient();

  /**
   * PV-12: the import was written into this chapter (a new version), however its dialog ended.
   * The editor reads the chapter again and starts from it (the page keys the form on the version); the local draft of
   * the old version is dropped (the dialog said unsaved changes go), other remotes are told.
   */
  function onImported(id: string) {
    localDraft.clear({ offered: true });
    const own = editorQueryKey(getGetChapterQueryKey(id));
    const reads = queryClient.getQueryCache().find({ queryKey: own, exact: true })?.isActive() === true;
    void invalidateCopies(queryClient, id, !guard.isOpen()).then(() => {
      // A read that failed starts no editor: a later one, for another reason, must not take the request up.
      if (openerRef && queryClient.getQueryState(own)?.error) openerRef.current = undefined;
    });
    events.emit('content:changed', { kind: 'chapter', id });
    // The page of a chapter this form has just created reads nothing by itself; after `reload` the notice of the new
    // editor takes the keyboard.
    if (!reads) void reload();
    else if (openerRef) openerRef.current = 'import';
  }

  /** PV-13: a version was restored; the editor starts again from the returned chapter (a new version). */
  function onVersionRestored(next: Chapter, restoredVersion: number) {
    localDraft.clear({ offered: true });
    let note: string | undefined;
    if (next.id) {
      const pageKey = getGetChapterQueryKey(next.id);
      // The answer of a write leaves `myRight` out: a copy on hand keeps its own, without one none is written.
      queryClient.setQueryData<Chapter>(pageKey, (old) => old && { ...next, myRight: old.myRight });
      // Only an open editor: written after it was left, the copy would stay and start the next editor without a read.
      // And only this one's: a copy read since belongs to another editor, which would start again and lose its text
      // (#584). The message tells its author instead.
      const editorKey = editorQueryKey(pageKey);
      const copy = queryClient.getQueryData<Chapter>(editorKey);
      if (guard.isOpen()) {
        close();
        if (openerRef) openerRef.current = 'history';
        // With its own `myRight`, or a co-author's restore would turn the editor into "not yours".
        if (queryClient.getQueryState(editorKey))
          queryClient.setQueryData<Chapter>(editorKey, { ...next, myRight: copy?.myRight });
      } else {
        const older = copy !== undefined && (copy.version ?? 1) < (next.version ?? 1);
        note = older ? t('editor.left.restoredOpen', { name: next.name ?? '' }) : (next.name ?? '');
      }
      queryClient.removeQueries({ queryKey: getListChaptersQueryKey(), type: 'inactive' });
      void queryClient.invalidateQueries({ queryKey: getListChaptersQueryKey() });
      events.emit('content:changed', { kind: 'chapter', id: next.id });
    }
    const title = t('editor.history.restored', { version: restoredVersion });
    showToast({ tone: 'success', title, ...(note ? { description: note } : null) });
  }

  /** The chapter is a draft again: only its state and version changed, so the form stays as it is. */
  function onUnpublished(next: Chapter) {
    void invalidateCopies(queryClient, next.id!, true);
    events.emit('content:changed', { kind: 'chapter', id: next.id! });
    onStay(next);
  }

  return { onImported, onVersionRestored, onUnpublished };
}
