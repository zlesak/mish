import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { Chapter } from '@mish/api-client/chapters';
import type { AreaRef, ChapterContent } from '@mish/content';
import {
  chapterDraftReducer,
  draftChanged,
  startDraft,
  type AreaName,
  type ChapterDraftBody,
  type SentFields,
} from './chapterDraft';
import { mainAreasOf, type HeldArea } from './findings';

const EMPTY: ChapterContent = { blocks: [] };

export interface ChapterDraftInput {
  /** The stored chapter; absent while a new one is written. */
  chapter: Chapter | undefined;
  /** The local draft the form starts again from ("Obnovit"). */
  restored: ChapterDraftBody | undefined;
  /** The models, an area or the content changed: what a refused save said no longer holds. Stable. */
  onRevised: () => void;
}

/** The draft of the form (chapterDraft.ts): its state, what is stored and what the teacher does to it. */
export function useChapterDraft({ chapter, restored, onRevised }: ChapterDraftInput) {
  /** What is stored. */
  const start = useMemo<ChapterDraftBody>(
    () => ({
      name: chapter?.name ?? '',
      description: chapter?.description ?? '',
      mainModelId: chapter?.mainModelId ?? null,
      subModels: Object.fromEntries((chapter?.subchapterModels ?? []).map((s) => [s.headingBlockId, s.modelId])),
      mainAreas: mainAreasOf(chapter?.mainAreas ?? []),
      content: (chapter?.content as ChapterContent | undefined) ?? EMPTY,
    }),
    [chapter],
  );
  // Read once: a save that leaves the editor open must not start the rich-text editor again.
  const [initialContent] = useState(() => restored?.content ?? start.content);
  const [draft, dispatch] = useReducer(chapterDraftReducer, { start, restored }, startDraft);
  const { name, description, mainModelId, subModels, mainAreas, raw } = draft;
  const current = useMemo<ChapterDraftBody>(
    () => ({ name, description, mainModelId, subModels, mainAreas, content: raw }),
    [name, description, mainModelId, subModels, mainAreas, raw],
  );

  /** Counts the changes of the content: at once, a save asks before React has rendered them. */
  const editsRef = useRef(0);

  const revise = useCallback(
    (action: Parameters<typeof dispatch>[0]) => {
      dispatch(action);
      onRevised();
    },
    [onRevised],
  );
  const typeContent = useCallback(
    (content: ChapterContent) => {
      const changed = content !== initialContent;
      if (changed) editsRef.current++;
      revise({ type: 'contentTyped', content, changed });
    },
    [initialContent, revise],
  );
  // The editor says it on every keystroke, and an action sent to a reducer renders the form even when it changes
  // nothing: sent only while the content is not yet marked as changed.
  const changedRef = useRef(draft.contentChanged);
  useLayoutEffect(() => {
    changedRef.current = draft.contentChanged;
  }, [draft.contentChanged]);
  const startTyping = useCallback(() => {
    if (!changedRef.current) dispatch({ type: 'typingStarted' });
  }, []);

  return {
    draft,
    /** What is stored, and what the form holds, as the local draft keeps them. */
    start,
    current,
    changed: draftChanged(draft, start),
    initialContent,
    typeName: (next: string) => dispatch({ type: 'nameTyped', name: next }),
    typeDescription: (next: string) => dispatch({ type: 'descriptionTyped', description: next }),
    typeContent,
    startTyping,
    readContent: (content: ChapterContent) => dispatch({ type: 'contentRead', content }),
    chooseMainModel: (modelId: string, areaName: AreaName) => revise({ type: 'mainModelChosen', modelId, areaName }),
    chooseSubchapterModel: (headingId: string, modelId: string, areaName: AreaName) =>
      revise({ type: 'subchapterModelChosen', headingId, modelId, areaName }),
    removeSubchapterModel: (headingId: string, areaName: AreaName) =>
      revise({ type: 'subchapterModelRemoved', headingId, areaName }),
    undoModelChange: (rows: readonly { id: string }[], areaName: AreaName) =>
      revise({ type: 'modelChangeUndone', rows, areaName }),
    chooseMainArea: (key: string, area: AreaRef) => revise({ type: 'mainAreaChosen', key, area }),
    removeMainArea: (key: string) => revise({ type: 'mainAreaRemoved', key }),
    findOlderCreate: () => dispatch({ type: 'olderCreateFound' }),
    /** A save is stored and the editor stays (useSaveMark). */
    stayedAfterSave(editedSince: boolean, forgotten: ReadonlySet<HeldArea['dropped']>, sent: SentFields) {
      // At once, so that a keystroke before the next render marks the content again.
      changedRef.current = editedSince;
      dispatch({ type: 'savedAndStayed', editedSince, forgotten, sent });
    },
    editsRef,
  };
}

/**
 * Tells a save what was typed while it ran: `markSave` is taken when it starts. Call it where the save is declared:
 * the React compiler's lint rules give up on a component whose functions reach each other with no hook between them.
 */
export function useSaveMark({ draft, editsRef, stayedAfterSave }: ReturnType<typeof useChapterDraft>) {
  const { name, description, mainModelId, subModels, mainAreas } = draft;
  const fields = [name, description, mainModelId, subModels, mainAreas];
  const fieldsRef = useRef(fields);
  useEffect(() => {
    fieldsRef.current = fields;
  });
  return function markSave() {
    const edits = editsRef.current;
    // What a change of model kept out before this save is left out of it for good.
    const forgotten = new Set(Object.values(mainAreas).flatMap((area) => area.dropped ?? []));
    const contentEdited = () => editsRef.current !== edits;
    const sent = { name, description, mainModelId, subModels, mainAreas };
    return {
      /** Anything was changed since. */
      edited: () => contentEdited() || fieldsRef.current.some((value, i) => value !== fields[i]),
      /** The save is stored and the editor stays: the rest is unsaved. */
      stayed: () => stayedAfterSave(contentEdited(), forgotten, sent),
    };
  };
}
