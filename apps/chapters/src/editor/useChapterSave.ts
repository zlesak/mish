// The save of the chapter editor (#552): the check before it, saving and publishing, a new chapter's create, conflicts
// and answers that are lost, what becomes of an editor that stays or was left, and deleting. The state is saveState.ts.
import { useEffect, useReducer, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  createdItem,
  editorQueryKey,
  failureOutcome,
  isApiError,
  nextVersion,
  publishSaved,
  sameContent,
  sendCreate,
  sendSave,
  type LostSave,
  type OpenCreate,
  useTakesLong,
} from '@mish/api-client';
import {
  createChapter,
  deleteChapter,
  getChapter,
  getGetChapterQueryKey,
  getListChapterAccessGrantsQueryKey,
  getListChaptersQueryKey,
  publishChapter,
  updateChapter,
  type Chapter,
  type ChapterInput,
  type PublishAccess as PublishAccessBody,
} from '@mish/api-client/chapters';
import type { ChapterContent } from '@mish/content';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { toastSaved, useSaveRun, warnLeft, warnLeftSave } from '@mish/remote-kit/save';
import { useLeaveGuard } from '@mish/ui/leave-guard';
import { useLocalDraft } from '@mish/ui/local-draft';
import { useFailureFocus } from '@mish/ui/notification';
import { SAME_PAGE_STATE } from '@mish/ui/page';
import { showToast } from '@mish/ui/toast';
import type { PublishChoice } from '../access/publish-choice';
import { useProblemText } from '../common/problem';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import type { ContentEditorHandle } from './adapter';
import { dropCopies, invalidateCopies } from './chapterCopies';
import type { ChapterDraftBody } from './chapterDraft';
import type { SaveIntent } from './EditorActionBar';
import {
  hasErrors,
  mainAreasToSave,
  serverFindings,
  subchapterModelsToSave,
  type EditorCheck,
  type EditorFinding,
} from './findings';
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

/** What a save sends and a stored chapter holds of it. */
const savedFields = (c: Chapter) => ({
  name: c.name,
  description: c.description ?? null,
  content: c.content,
  mainModelId: c.mainModelId,
  subchapterModels: c.subchapterModels ?? [],
  mainAreas: c.mainAreas ?? [],
});

export function useChapterSave(input: ChapterSaveInput) {
  const { chapter, basePath, events, form, check, areasReady, choice, setOpen, onAskReaders, setRefused } = input;
  const { editorRef, blockedRef, onRestore, onStay, onCreated, unknownRef, lostRef, createRef } = input;
  const { t } = useTranslation('chapters');
  const navigate = useNavigate();
  const viewer = useViewer();
  const problemText = useProblemText();
  const queryClient = useQueryClient();
  const editing = chapter !== undefined;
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
  const guard = useLeaveGuard(dirty, navigate, sending, input.covered);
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

  // #574: once this editor was left, the editor's copy (under the page's key) is another open form's: reading it again
  // would start that form again and drop what is typed there.
  const invalidate = (id: string, keep = false) => invalidateCopies(queryClient, id, keep || !guard.isOpen());

  /** The refused publish's own reason: a chosen group that cannot be used, else the problem's catalogue text. */
  const publishRefusalText = (error: unknown): string =>
    isApiError(error) && error.errors?.some((e) => e.code === 'GROUP_NOT_FOUND')
      ? t('access:add.groupGone')
      : problemText(error);

  /** "Kapitola se mezitím změnila", its differences folded. */
  async function openConflict(
    publish: { unknown: boolean } | null = null,
    unsent = false,
    keep?: () => Promise<boolean>,
  ) {
    // A new chapter's text is on the server; a stored one's is kept for the version the author may load next.
    const store = keep ?? (editing ? () => localDraft.keep() : undefined);
    const kept = store !== undefined && (await store());
    const conflict = publish
      ? ({ about: 'publish', unknown: publish.unknown } as const)
      : ({ about: 'write', moved: unsent, kept } as const);
    dispatch({ type: 'conflictMet', conflict });
    setOpen('conflict');
  }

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

  /** The version the next write or delete of the stored chapter starts from. */
  const writeVersion = () =>
    nextVersion(() => getChapter(chapter!.id!), chapter!.version, unknownRef.current, lostRef.current);

  const markSave = useSaveMark(form);

  // `toNobody`: the publish leaves the chapter without a reader, which the message about it says.
  const save = (intent: SaveIntent, content: ChapterContent, access?: PublishAccessBody, toNobody = false) =>
    running.run(() => write(intent, content, access, toNobody));

  async function write(
    intent: SaveIntent,
    content: ChapterContent,
    access: PublishAccessBody | undefined,
    toNobody: boolean,
  ) {
    setOpen(null);
    // Also takes back what was said about an earlier publish.
    dispatch({ type: 'saveStarted', kind: intent });
    fromRef.current = intent === 'draft' && !published ? 'draft' : 'main';
    const mark = markSave();
    const typed = async () => {
      // The last key strokes may not have been reported yet.
      await editorRef.current?.save();
      return mark.edited();
    };
    // The chosen readers stay with the history entry, so a form read again never preselects all signed-in instead.
    if (editing && access)
      void navigate(hrefs.edit(basePath, chapter.id!), { replace: true, state: { publishChoice: choice } });
    const { name, description, mainModelId, subModels, mainAreas } = form.draft;
    const body: ChapterInput = {
      name: name.trim(),
      description: description.trim() === '' ? null : description.trim(),
      content,
      mainModelId: mainModelId!,
      subchapterModels: subchapterModelsToSave(content, subModels),
      mainAreas: mainAreasToSave(content, mainAreas),
    };
    /**
     * For an editor that goes: stores what was typed while saving as unsaved work of the saved chapter, so that the
     * chapter offers it on its next opening. Without typing, or when that does not work, the local record goes.
     */
    const keepTyped = async () => {
      const kept = (await typed()) && (await localDraft.keep({ id, version }));
      if (!kept) localDraft.clear();
      return kept;
    };
    let id = chapter?.id ?? '';
    // Whatever the save ends with (stored, a conflict, no answer), the other pages' copies are old.
    dropCopies(queryClient, id);
    let stored: Chapter | undefined;
    let version = 0;
    // What the text is stored over; a new chapter has none until its create is known.
    let target = chapter;
    // The chapter an earlier create without an answer turned out to have made, with older text (#646).
    let found: Chapter | undefined;
    const keepText = () => (found ? localDraft.keep({ id, version: found.version! }) : localDraft.keep());
    // #715: the text is in the browser before the request leaves it.
    localDraft.writeNow({ name, description, mainModelId, subModels, mainAreas, content });
    // False while only the read before the write runs.
    let sent = !editing;
    try {
      if (!target) {
        const first = await sendCreate(
          (input, key) => {
            // The local draft takes the open create along: a reload, or a new form, repeats it instead of creating.
            void localDraft.keep();
            return createChapter(input, { headers: { 'Idempotency-Key': key } });
          },
          body,
          createRef,
          getChapter,
        );
        id = first.created.id ?? '';
        version = first.created.version ?? 1;
        const read = first.repeated ? await createdItem(createRef, () => getChapter(id)) : undefined;
        createRef.current = undefined;
        if (sameContent(first.body, body)) stored = first.created;
        else {
          // Over the version the create made: a later change by someone else is a conflict.
          target = found = { ...read!, version };
          sent = true;
          if (guard.isOpen()) {
            form.findOlderCreate();
            goOn(found);
          }
        }
      }
      if (target) {
        const { version: over, state } = target;
        const from = found ? over! : await writeVersion();
        sent = true;
        stored = await sendSave(
          () => updateChapter(id, { ...body, version: from }),
          () => getChapter(id),
          { version: from, state, holds: (saved) => sameContent(savedFields(saved), body) },
          lostRef,
        );
        unknownRef.current = undefined;
        version = stored.version ?? 1;
      }
      stored = stored!;
      let current = stored;
      // A published chapter stays published after an update (chapter.yaml updateChapter): nothing more to do.
      if (intent === 'publish' && !published) {
        // The dialog's copy of the chapter's access is out of date once it is published: the page reads it anew.
        queryClient.removeQueries({ queryKey: getListChapterAccessGrantsQueryKey(id) });
        const outcome = await publishSaved(
          () => publishChapter(id, { version, ...(access ? { access } : {}) }),
          () => getChapter(id),
          version,
        );
        if (outcome !== 'published') {
          // A new chapter goes on under its edit address.
          await typed();
          if (!guard.isOpen()) await keepTyped();
          else if (!editing) stay(stored, mark);
          return publishUnsettled(id, version, outcome === 'unknown');
        }
        current = { ...stored, state: 'published', version: version + 1 };
      }
      if ((await typed()) && guard.isOpen()) {
        stay(current, mark);
        const title = intent === 'publish' ? t('editor.toast.publishedEarlier') : t('editor.toast.savedEarlier');
        return showToast({ tone: 'warning', title });
      }
      const done = intent === 'publish' ? 'published' : editing ? 'saved' : 'created';
      finish(id, done, await keepTyped(), toNobody);
    } catch (error) {
      dispatch({ type: 'ended' });
      if (stored) {
        // Deleted since the save: the edit page reads it again from nothing and says so.
        const gone = isApiError(error) && error.status === 404;
        const late = await typed();
        // The chapter is stored, only publishing failed (or was refused): the editor goes on from the stored version and
        // says what is left (a second save from the old one would hit VERSION_CONFLICT or a duplicate).
        if (guard.isOpen() && !gone) {
          stay(stored, mark);
          dispatch({ type: 'publishFailed', problem: publishRefusalText(error) });
          if (late) showToast({ tone: 'warning', title: t('editor.toast.savedEarlier') });
          return;
        }
        void invalidate(id);
        if (gone) {
          localDraft.clear({ offered: true });
          // The page keeps a form whose copy it still holds, so that copy goes; only this editor's (#574).
          const copy = editorQueryKey(getGetChapterQueryKey(id));
          if (guard.isOpen()) void queryClient.resetQueries({ queryKey: copy });
        } else await keepTyped();
        // #574: the editor was left meanwhile; the author stays where they are.
        if (!guard.isOpen()) return warnLeft(gone ? t('editor.left.gone') : t('editor.publishFailed.title'), body.name);
        guard.release(hrefs.edit(basePath, id), undefined, true);
      } else if (!guard.isOpen()) {
        // #584: nothing on screen shows the failure any more. Without an answer the chapter may be saved all the same.
        const texts = {
          notSaved: t('editor.left.notSaved'),
          saveUnknown: t('editor.left.saveUnknown'),
          saveConflict: t('editor.left.saveConflict'),
        };
        const kept = await keepText();
        warnLeftSave(error, sent, texts, kept ? t('editor.left.draft', { name: body.name }) : body.name);
      } else if (isApiError(error) && error.code === 'VERSION_CONFLICT')
        await openConflict(null, !sent, found ? keepText : undefined);
      else if (isApiError(error) && error.status === 422 && error.errors?.length) {
        setRefused(serverFindings(error.errors, content, body.mainAreas));
        dispatch({ type: 'failed', failure: { error, of: 'save' }, blocked: true });
      } else {
        dispatch({ type: 'failed', failure: { error, of: 'save' } });
      }
    }
  }

  /**
   * The editor stays open: the saved version is the stored state, what was typed since is unsaved. A new chapter takes
   * the address of its edit page.
   */
  function stay(saved: Chapter, mark: ReturnType<typeof markSave>) {
    mark.stayed();
    goOn(saved);
    dispatch({ type: 'ended' });
  }

  /** The form goes on over the stored chapter; a new one takes the address of its edit page. */
  function goOn(saved: Chapter) {
    void invalidate(saved.id!, true);
    events.emit('content:changed', { kind: 'chapter', id: saved.id! });
    onStay(saved);
    if (editing) return;
    onCreated(saved.id!);
    const state = { ...SAME_PAGE_STATE, publishChoice: choice };
    guard.replace(hrefs.edit(basePath, saved.id!), state);
  }

  /** The chapter is saved; publishing met someone else's change, or its result could not be read. */
  async function publishUnsettled(id: string, version: number, unknown: boolean) {
    void invalidate(id, true);
    events.emit('content:changed', { kind: 'chapter', id });
    dispatch({ type: 'ended' });
    if (unknown) unknownRef.current = version;
    if (!guard.isOpen()) {
      // Unknown also when the chapter was deleted meanwhile, so nothing says it is saved.
      const title = unknown ? t('editor.publishUnknown.title') : t('editor.publishConflict.title');
      return warnLeft(title, form.draft.name.trim());
    }
    await openConflict({ unknown });
  }

  /** Says that the published chapter has no reader yet, with the way to its access on the chapter's page. */
  function toastNobody(id: string, description: string | undefined) {
    showToast({
      tone: 'info',
      title: t('editor.toast.publishedNobody'),
      ...(description ? { description } : {}),
      action: {
        label: t('editor.toast.setAccess'),
        onPress: () => void navigate(`${hrefs.detail(basePath, id)}#access-title`),
      },
    });
  }

  function finish(id: string, what: 'created' | 'saved' | 'published', keeps: boolean, toNobody: boolean) {
    void invalidate(id);
    events.emit('content:changed', { kind: 'chapter', id });
    const toast = {
      created: t('editor.toast.created'),
      saved: t('editor.toast.saved'),
      published: t('editor.toast.published'),
    }[what];
    // #574: a save that ends after the editor was left names the chapter.
    const name = form.draft.name.trim();
    const description = keeps ? t('editor.left.draft', { name }) : name;
    if (toNobody) toastNobody(id, guard.isOpen() ? undefined : description);
    else toastSaved(toast, guard.isOpen(), description);
    guard.release(hrefs.detail(basePath, id));
  }

  async function remove() {
    if (!chapter?.id) return;
    dispatch({ type: 'deleteStarted' });
    fromRef.current = 'delete';
    let sent = false;
    try {
      const version = await writeVersion();
      sent = true;
      await deleteChapter(chapter.id, { version });
      dropCopies(queryClient, chapter.id);
      void queryClient.invalidateQueries({ queryKey: getListChaptersQueryKey() });
      events.emit('content:changed', { kind: 'chapter', id: chapter.id });
      showToast({ tone: 'success', title: t('editor.toast.deleted', { name: chapter.name ?? '' }) });
      localDraft.clear({ offered: true });
      guard.release(hrefs.list(basePath));
    } catch (error) {
      dispatch({ type: 'ended' });
      if (!guard.isOpen()) {
        const outcome = failureOutcome(error);
        const refused = isApiError(error) && error.status === 404 ? problemText(error) : t('editor.left.notDeleted');
        const title = !sent || outcome === 'refused' ? refused : t('editor.left.deleteUnknown');
        if (outcome) warnLeft(title, chapter.name ?? '');
      } else if (isApiError(error) && error.code === 'VERSION_CONFLICT') await openConflict(null, !sent);
      else {
        setOpen(null);
        const of = sent && failureOutcome(error) === 'unanswered' ? 'delete-unknown' : 'delete';
        dispatch({ type: 'failed', failure: { error, of } });
      }
    }
  }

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
    remove,
    openConflict,
    /** The `data-opens` of the button a closed conflict dialog returns to. */
    returnsTo: () => fromRef.current,
    openedFromHistory: () => {
      fromRef.current = 'history';
    },
    forgetFailure: () => dispatch({ type: 'writeAsked' }),
    forgetRefusal: () => dispatch({ type: 'readersChanged' }),
    showDifferences: (shown: boolean) => dispatch({ type: 'differencesToggled', shown }),
  };
}
