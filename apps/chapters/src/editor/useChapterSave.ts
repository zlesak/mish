// The save of the chapter editor (#552): the check before it, saving and publishing, a new chapter's create, conflicts
// and answers that are lost, what becomes of an editor that stays or was left, and deleting. The state is saveState.ts.
import { useEffect, useReducer, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { type LostSave, type OpenCreate, sameContent, useTakesLong } from '@mish/api-client';
import type { Chapter, ChapterInput, PublishAccess as PublishAccessBody } from '@mish/api-client/chapters';
import type { ChapterContent } from '@mish/content';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { useSaveRun } from '@mish/remote-kit/save';
import { useLeaveGuard } from '@mish/ui/leave-guard';
import { useLocalDraft } from '@mish/ui/local-draft';
import { useFailureFocus } from '@mish/ui/notification';
import type { PublishChoice } from '../access/publish-choice';
import { useProblemText } from '../common/problem';
import { hrefs } from '../routes';
import { useViewer } from '../common/viewer';
import type { ContentEditorHandle } from './adapter';
import { openConflict, removeChapter, savedFields, writeChapter, type ChapterWrite } from './chapterWrite';
import type { ChapterDraftBody } from './chapterDraft';
import type { SaveIntent } from './EditorActionBar';
import { hasErrors, type EditorCheck, type EditorFinding } from './findings';
import { blockedOf, failureOf, savingOf, saveStateReducer, startSaveState } from './saveState';
import { useSaveMark, type useChapterDraft } from './useChapterDraft';

export interface ChapterSaveInput {
  /** The stored chapter; absent while a new one is written. */
  chapter: Chapter | undefined;
  basePath: string;
  events: RemoteAppProps['events'];
  form: ReturnType<typeof useChapterDraft>;
  /** The editor's check of a document, over the rest of the form. */
  check: (content: ChapterContent) => EditorCheck;
  /** False while the chapter's models are read: nothing is saved over areas that could not be judged. */
  areasReady: boolean;
  /** The readers chosen for a publish. */
  choice: PublishChoice;
  /** A dialog is open over the page. */
  covered: boolean;
  setOpen: (open: 'publish' | 'conflict' | null) => void;
  /** A draft, or a published chapter with warnings, is to be published: the dialog asks. */
  onAskReaders: () => void;
  setRefused: Dispatch<SetStateAction<EditorFinding[]>>;
  editorRef: RefObject<ContentEditorHandle | null>;
  /** The notice of what blocks the save: it takes the focus. */
  blockedRef: RefObject<HTMLDivElement | null>;
  /** The form was started from a restored local draft, or a save has already left it open. */
  restored: boolean;
  stayed: boolean;
  onRestore: (body: ChapterDraftBody) => void;
  onStay: (saved: Chapter) => void;
  onCreated: (id: string) => void;
  unknownRef: RefObject<number | undefined>;
  lostRef: RefObject<LostSave<Chapter> | undefined>;
  createRef: RefObject<OpenCreate<ChapterInput> | undefined>;
}

export function useChapterSave(input: ChapterSaveInput) {
  const { chapter, form, check, areasReady, onAskReaders } = input;
  const { editorRef, blockedRef, onRestore, createRef, lostRef } = input;
  const { t } = useTranslation('chapters');
  const navigate = useNavigate();
  const viewer = useViewer();
  const problemText = useProblemText();
  const queryClient = useQueryClient();
  const published = chapter?.state === 'published';

  const [state, dispatch] = useReducer(saveStateReducer, startSaveState);
  const saving = savingOf(state.status);
  const failure = failureOf(state.status);
  // The button the conflict dialog gives the focus back to.
  const fromRef = useRef('main');
  // The latest press of a save button: an earlier one that still waits for the editor is dropped (#881).
  const pressRef = useRef(0);
  const running = useSaveRun();

  const dirty = saving === null && form.changed;
  // #715: a delete loses nothing; any other save on its way is unsaved work until the server has answered.
  const sending = saving !== null && saving !== 'delete';
  // CH-081: Back and Forward between the editor and its versions leave nothing.
  const ownPaths = chapter?.id
    ? [hrefs.edit(input.basePath, chapter.id), hrefs.versions(input.basePath, chapter.id)]
    : [];
  const guard = useLeaveGuard(dirty, navigate, sending, input.covered, (path) => ownPaths.includes(path));
  const takesLong = useTakesLong(sending);
  const lostPictures = () => editorRef.current?.lostPictures() ?? 0;
  // The pictures lost before the question about leaving opened: the notice of a later one is behind it.
  const lostAtQuestionRef = useRef<number | null>(null);
  // Before the press that waits for the editor.
  const lostAtPressRef = useRef<number | null>(null);
  const asked = guard.pending !== null;
  useEffect(() => {
    lostAtQuestionRef.current = asked ? (editorRef.current?.lostPictures() ?? 0) : null;
  }, [asked, editorRef]);
  // #638: after a save that failed, back to the pressed button (the content's `data-opens`).
  useFailureFocus(
    failure?.error ?? null,
    () => document.querySelector<HTMLElement>(`[data-opens="${fromRef.current}"]`),
    guard.pending !== null,
  );
  // The alert takes the focus, so a keyboard and screen-reader user lands on what to fix. The frame is asked for from an
  // effect: the notice is on the page only after the render that follows the refusal, and a frame may come before that
  // render; WebKit does not scroll to a node that has not been laid out yet (#815).
  useEffect(() => {
    if (state.refusals === 0) return undefined;
    const frame = requestAnimationFrame(() => blockedRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [state.refusals, blockedRef]);

  // The local draft (R57, NAV-007): written every five seconds while there are unsaved changes, offered on the next start.
  const localDraft = useLocalDraft<ChapterDraftBody>({
    sub: viewer.user?.id,
    kind: 'chapter',
    id: chapter?.id,
    server: chapter
      ? { version: chapter.version ?? 1, updated: chapter.updated ? Date.parse(chapter.updated) : null }
      : undefined,
    start: form.start,
    current: form.current,
    // Kept while the save runs: the author may leave, and the save may fail (#584).
    dirty: form.changed,
    offerEnabled: !input.restored && !input.stayed,
    // A draft without main areas (stored before the field) keeps the chapter's, so it is compared with them.
    equals: (a, b) => sameContent({ mainAreas: form.start.mainAreas, ...a }, { mainAreas: form.start.mainAreas, ...b }),
    openCreate: createRef,
    onRestore,
  });

  /** The freshest document: asked from the editor (its last change may not have reached `raw` yet). */
  async function currentCheck() {
    const latest = editorRef.current ? await editorRef.current.save() : form.draft.raw;
    form.readContent(latest);
    return check(latest);
  }

  async function requestSave(intent: SaveIntent) {
    if (running.isRunning()) return;
    dispatch({ type: 'writeAsked' });
    const press = ++pressRef.current;
    // A press that takes over from a waiting one also takes over what was lost since.
    const lostBefore = lostAtPressRef.current ?? lostAtQuestionRef.current ?? lostPictures();
    lostAtPressRef.current = lostBefore;
    // Takes long while a pasted picture is on its way.
    const latest = await currentCheck();
    if (press !== pressRef.current) return;
    lostAtPressRef.current = null;
    // A picture that failed while this press waited, or behind the question about leaving: the author reads about it
    // before anything is sent (CH-033).
    const lost = lostPictures() - lostBefore;
    if (lost > 0) {
      dispatch({ type: 'picturesLost', count: lost });
      return;
    }
    if (hasErrors(latest.findings) || !latest.content || !areasReady) {
      dispatch({ type: 'checkFailed' });
      return;
    }
    dispatch({ type: 'checkPassed' });
    // A draft is published through the dialog that asks who reads it (#248); a published chapter only when it has
    // warnings (its readers do not change by saving).
    if (intent === 'publish' && (!published || latest.findings.some((f) => f.severity === 'warning'))) {
      onAskReaders();
      return;
    }
    await save(intent, latest.content);
  }

  const markSave = useSaveMark(form);

  /** What one save or delete works with, as the press that started it sees it. */
  const context = (): ChapterWrite => ({
    ...input,
    guard,
    localDraft,
    markSave,
    dispatch,
    queryClient,
    navigate,
    t,
    problemText,
    fromRef,
  });

  const save = (intent: SaveIntent, content: ChapterContent, access?: PublishAccessBody, toNobody = false) =>
    running.run(() => writeChapter(context(), intent, content, { access, toNobody }));

  return {
    state,
    saving,
    blocked: blockedOf(state.status),
    failure,
    dirty,
    sending,
    guard,
    takesLong,
    localDraft,
    currentCheck,
    requestSave,
    /** The publish dialog was confirmed. */
    publish: (content: ChapterContent, access?: PublishAccessBody, toNobody?: boolean) =>
      save('publish', content, access, toNobody),
    remove: () => removeChapter(context()),
    /** A request of another kind: no save goes beside it. */
    alone: running.run,
    /** "Zrušit publikování" got no answer and may still be done: the next write reads the chapter first. */
    unpublishLost: () => {
      if (!chapter) return;
      const sent = savedFields(chapter);
      lostRef.current = {
        version: chapter.version ?? 1,
        state: 'draft',
        holds: (found) => sameContent(savedFields(found), sent),
      };
    },
    openConflict: (error?: unknown) => openConflict(context(), null, false, undefined, error),
    /** The `data-opens` of the button a closed conflict dialog returns to. */
    returnsTo: () => fromRef.current,
    /** Something else than a save may meet a conflict: the `data-opens` of its button. */
    openedFrom: (opener: string) => {
      fromRef.current = opener;
    },
    forgetFailure: () => dispatch({ type: 'writeAsked' }),
    forgetRefusal: () => dispatch({ type: 'readersChanged' }),
    showDifferences: (shown: boolean) => dispatch({ type: 'differencesToggled', shown }),
  };
}
