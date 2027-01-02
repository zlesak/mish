// One save or delete of the chapter editor (#552), after its check: the storing (@mish/remote-kit/store-item), the
// publish, and what the editor makes of each end: notices, the copy kept in the browser and the address. No hooks here.
import type { Dispatch, RefObject } from 'react';
import type { NavigateFunction } from 'react-router';
import type { QueryClient } from '@tanstack/react-query';
import {
  editorQueryKey,
  failureOutcome,
  isApiError,
  nextVersion,
  publishSaved,
  sameContent,
  savedBy,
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
import type { TFunction } from '@mish/i18n';
import { toastSaved, warnLeft, warnLeftStore } from '@mish/remote-kit/save';
import { storeItem, type StoreOutcome } from '@mish/remote-kit/store-item';
import type { useLeaveGuard } from '@mish/ui/leave-guard';
import type { useLocalDraft } from '@mish/ui/local-draft';
import { SAME_PAGE_STATE } from '@mish/ui/page';
import { closeToast, showToast } from '@mish/ui/toast';
import { hrefs } from '../routes';
import type { PublishFailure } from '../access/publish-choice';
import { dropCopies, invalidateCopies } from './chapterCopies';
import type { ChapterDraftBody } from './chapterDraft';
import type { SaveIntent } from './EditorActionBar';
import { mainAreasToSave, serverFindings, subchapterModelsToSave } from './findings';
import type { SaveAction } from './saveState';
import type { useSaveMark } from './useChapterDraft';
import type { ChapterSaveInput } from './useChapterSave';

/** The message that says what was typed during a save is not stored. */
const EARLIER = 'chapter-saved-earlier';

/** What one save or delete works with, as the press that started it sees it. */
export interface ChapterWrite extends ChapterSaveInput {
  guard: ReturnType<typeof useLeaveGuard>;
  localDraft: ReturnType<typeof useLocalDraft<ChapterDraftBody>>;
  markSave: ReturnType<typeof useSaveMark>;
  dispatch: Dispatch<SaveAction>;
  queryClient: QueryClient;
  navigate: NavigateFunction;
  t: TFunction<'chapters'>;
  problemText: (error: unknown) => string;
  /** The button the conflict dialog gives the focus back to. */
  fromRef: RefObject<string>;
}

/** A save on its way: what was sent, and what was typed since. */
interface Attempt {
  intent: SaveIntent;
  body: ChapterInput;
  /** The document the body was made of. */
  content: ChapterContent;
  mark: ReturnType<ReturnType<typeof useSaveMark>>;
  /** The chosen readers of a publish. */
  access: PublishAccessBody | undefined;
  /** The publish leaves the chapter without a reader, which the message about it says. */
  toNobody: boolean;
}

/** What a save sends and a stored chapter holds of it. */
export const savedFields = (c: Chapter) => ({
  name: c.name,
  description: c.description ?? null,
  content: c.content,
  mainModelId: c.mainModelId,
  subchapterModels: c.subchapterModels ?? [],
  mainAreas: c.mainAreas ?? [],
});

// #574: once this editor was left, the editor's copy (under the page's key) is another open form's: reading it again
// would start that form again and drop what is typed there.
const invalidate = ({ queryClient, guard }: ChapterWrite, id: string, keep = false) =>
  invalidateCopies(queryClient, id, keep || !guard.isOpen());

/** "Kapitola se mezitím změnila", its differences folded. */
export async function openConflict(
  { chapter, localDraft, dispatch, setOpen }: ChapterWrite,
  publish: { unknown: boolean } | null = null,
  unsent = false,
  keep?: () => Promise<boolean>,
  error?: unknown,
) {
  // A new chapter's text is on the server; a stored one's is kept for the version the author may load next.
  const store = keep ?? (chapter ? () => localDraft.keep() : undefined);
  const kept = store !== undefined && (await store());
  // Who saved, where the refusal says it.
  const by = savedBy(error);
  const who = by.who === 'other' ? {} : { by };
  const conflict = publish
    ? ({ about: 'publish', unknown: publish.unknown, ...who } as const)
    : ({ about: 'write', moved: unsent, kept, ...who } as const);
  dispatch({ type: 'conflictMet', conflict });
  setOpen('conflict');
}

/** The form goes on over the stored chapter; a new one takes the address of its edit page. */
function goOn(ctx: ChapterWrite, saved: Chapter) {
  void invalidate(ctx, saved.id!, true);
  ctx.events.emit('content:changed', { kind: 'chapter', id: saved.id! });
  ctx.onStay(saved);
  if (ctx.chapter) return;
  ctx.onCreated(saved.id!);
  const state = { ...SAME_PAGE_STATE, publishChoice: ctx.choice };
  ctx.guard.replace(hrefs.edit(ctx.basePath, saved.id!), state);
}

/**
 * The editor stays open: the saved version is the stored state, what was typed since is unsaved. A new chapter takes
 * the address of its edit page.
 */
function stay(ctx: ChapterWrite, { mark }: Attempt, saved: Chapter) {
  mark.stayed();
  goOn(ctx, saved);
  ctx.dispatch({ type: 'ended' });
}

/** True once something was typed after the body was sent. */
async function typed({ editorRef }: ChapterWrite, { mark }: Attempt) {
  // The last key strokes may not have been reported yet.
  await editorRef.current?.save();
  return mark.edited();
}

/**
 * For an editor that goes: stores what was typed while saving as unsaved work of the saved chapter, so that the
 * chapter offers it on its next opening. Without typing, or when that does not work, the local record goes.
 */
async function keepTyped(ctx: ChapterWrite, attempt: Attempt, id: string, version: number) {
  const kept = (await typed(ctx, attempt)) && (await ctx.localDraft.keep({ id, version }));
  if (!kept) ctx.localDraft.clear({ saved: true });
  return kept;
}

/** Stores the text; `older` is the chapter an earlier create without an answer made from other text (#646). */
async function store(ctx: ChapterWrite, body: ChapterInput) {
  const { chapter, form, guard, localDraft, createRef, lostRef, unknownRef } = ctx;
  let older: Chapter | undefined;
  const outcome = await storeItem<ChapterInput, Chapter>({
    body,
    target: chapter,
    memory: { create: createRef, lost: lostRef, unknownPublish: unknownRef },
    create: (input, key) => {
      // The local draft takes the open create along: a reload, or a new form, repeats it instead of creating.
      void localDraft.keep();
      return createChapter(input, { headers: { 'Idempotency-Key': key } });
    },
    read: getChapter,
    update: updateChapter,
    holds: (saved) => sameContent(savedFields(saved), body),
    onOlderCreate: (made, read) => {
      // Over the version the create made: a later change by someone else is a conflict.
      older = { ...read, version: made.version ?? 1 };
      if (guard.isOpen()) {
        form.findOlderCreate();
        goOn(ctx, older);
      }
      return older;
    },
  });
  return { outcome, older };
}

type Failed = Extract<StoreOutcome<Chapter>, { sent: boolean }>;

/** Nothing was stored, or it is not known: the text stays, and the author hears which. */
async function notStored(ctx: ChapterWrite, { body, content }: Attempt, outcome: Failed, older: Chapter | undefined) {
  const { guard, localDraft, t, dispatch, setRefused } = ctx;
  const { failure, error, sent } = outcome;
  const keepText = () => (older ? localDraft.keep({ id: older.id!, version: older.version! }) : localDraft.keep());
  dispatch({ type: 'ended' });
  if (!guard.isOpen()) {
    // #584: nothing on screen shows the failure any more. Without an answer the chapter may be saved all the same.
    const texts = {
      notSaved: t('chapters:editor.left.notSaved'),
      saveUnknown: t('chapters:editor.left.saveUnknown'),
      saveConflict: t('chapters:editor.left.saveConflict'),
    };
    const kept = await keepText();
    warnLeftStore(outcome, texts, kept ? t('chapters:editor.left.draft', { name: body.name }) : body.name);
  } else if (failure.known === 'conflict') await openConflict(ctx, null, !sent, older ? keepText : undefined, error);
  else if (failure.known === 'refused') {
    setRefused(serverFindings(failure.reasons, content, body.mainAreas));
    dispatch({ type: 'failed', failure: { error, of: 'save' }, blocked: true });
  } else dispatch({ type: 'failed', failure: { error, of: 'save' } });
}

/** The chapter is saved; publishing met someone else's change, or its result could not be read. */
async function publishUnsettled(ctx: ChapterWrite, id: string, version: number, unknown: boolean, error: unknown) {
  const { events, form, guard, t, dispatch, unknownRef } = ctx;
  void invalidate(ctx, id, true);
  events.emit('content:changed', { kind: 'chapter', id });
  dispatch({ type: 'ended' });
  if (unknown) unknownRef.current = version;
  if (!guard.isOpen()) {
    // Unknown also when the chapter was deleted meanwhile, so nothing says it is saved.
    const title = unknown ? t('chapters:editor.publishUnknown.title') : t('chapters:editor.publishConflict.title');
    return warnLeft(title, form.draft.name.trim());
  }
  await openConflict(ctx, { unknown }, false, undefined, error);
}

/** Says that the published chapter has no reader yet, with the way to its access on the chapter's page. */
function toastNobody({ basePath, navigate, t }: ChapterWrite, id: string, description: string | undefined) {
  showToast({
    tone: 'info',
    title: t('chapters:editor.toast.publishedNobody'),
    ...(description ? { description } : {}),
    action: {
      label: t('chapters:editor.toast.setAccess'),
      onPress: () => void navigate(`${hrefs.detail(basePath, id)}#access-title`),
    },
  });
}

/** What a save that worked is called. */
function savedTitle({ chapter, t }: ChapterWrite, intent: SaveIntent) {
  if (intent === 'publish') return t('chapters:editor.toast.published');
  return chapter ? t('chapters:editor.toast.saved') : t('chapters:editor.toast.created');
}

/** Saved (and published): the editor goes to the chapter's page. `keeps`: what was typed since is kept. */
function finish(ctx: ChapterWrite, { intent, toNobody }: Attempt, id: string, keeps: boolean) {
  const { basePath, events, form, guard, t } = ctx;
  void invalidate(ctx, id);
  events.emit('content:changed', { kind: 'chapter', id });
  const toast = savedTitle(ctx, intent);
  // #574: a save that ends after the editor was left names the chapter.
  const name = form.draft.name.trim();
  const description = keeps ? t('chapters:editor.left.draft', { name }) : name;
  if (toNobody) toastNobody(ctx, id, guard.isOpen() ? undefined : description);
  else toastSaved(toast, guard.isOpen(), description);
  guard.release(hrefs.detail(basePath, id));
}

/** The refused publish's own reason: a chosen group that cannot be used, else the problem's catalogue text. */
const publishRefusalText = ({ t, problemText }: ChapterWrite, error: unknown): string =>
  isApiError(error) && error.errors?.some((e) => e.code === 'GROUP_NOT_FOUND')
    ? t('access:add.groupGone')
    : problemText(error);

/** The models a refused publish names (MODEL_NOT_PUBLISHED). */
const unpublishedModels = (error: unknown): PublishFailure['models'] =>
  isApiError(error) && error.code === 'MODEL_NOT_PUBLISHED'
    ? (error.params?.['models'] as PublishFailure['models'])
    : undefined;

/**
 * Stored, only publishing failed (or was refused): the editor goes on from the stored version and says what is left
 * (a second save from the old one would hit VERSION_CONFLICT or a duplicate).
 */
async function storedOnly(ctx: ChapterWrite, attempt: Attempt, id: string, stored: Chapter, error: unknown) {
  const { basePath, guard, localDraft, queryClient, t, dispatch } = ctx;
  dispatch({ type: 'ended' });
  // Deleted since the save: the edit page reads it again from nothing and says so.
  const gone = isApiError(error) && error.status === 404;
  const late = await typed(ctx, attempt);
  if (guard.isOpen() && !gone) {
    stay(ctx, attempt, stored);
    dispatch({ type: 'publishFailed', problem: publishRefusalText(ctx, error), models: unpublishedModels(error) });
    if (late) showToast({ id: EARLIER, tone: 'warning', title: t('chapters:editor.toast.savedEarlier') });
    return;
  }
  void invalidate(ctx, id);
  if (gone) {
    localDraft.clear({ offered: true });
    // The page keeps a form whose copy it still holds, so that copy goes; only this editor's (#574).
    const copy = editorQueryKey(getGetChapterQueryKey(id));
    if (guard.isOpen()) void queryClient.resetQueries({ queryKey: copy });
  } else await keepTyped(ctx, attempt, id, stored.version ?? 1);
  // #574: the editor was left meanwhile; the author stays where they are.
  if (!guard.isOpen()) {
    const title = gone ? t('chapters:editor.left.gone') : t('chapters:editor.publishFailed.title');
    return warnLeft(title, attempt.body.name);
  }
  guard.release(hrefs.edit(basePath, id), undefined, true);
}

/** Publishes the stored chapter if that was asked, and says how the save ended. */
async function afterStore(
  ctx: ChapterWrite,
  attempt: Attempt,
  id: string,
  stored: Chapter,
): Promise<(() => Promise<void>) | undefined> {
  const { chapter, guard, queryClient, t } = ctx;
  const { intent, access } = attempt;
  const version = stored.version ?? 1;
  let current: Chapter = stored;
  // A published chapter stays published after an update (chapter.yaml updateChapter): nothing more to do.
  if (intent === 'publish' && chapter?.state !== 'published') {
    // The dialog's copy of the chapter's access is out of date once it is published: the page reads it anew.
    queryClient.removeQueries({ queryKey: getListChapterAccessGrantsQueryKey(id) });
    let refusal: unknown;
    const outcome = await publishSaved(
      () => publishChapter(id, { version, ...(access ? { access } : {}) }),
      () => getChapter(id),
      version,
      (error) => (refusal = error),
    );
    if (outcome !== 'published') {
      // A new chapter goes on under its edit address.
      await typed(ctx, attempt);
      if (!guard.isOpen()) await keepTyped(ctx, attempt, id, version);
      else if (!chapter) stay(ctx, attempt, stored);
      return () => publishUnsettled(ctx, id, version, outcome === 'unknown', refusal);
    }
    current = { ...stored, state: 'published', version: version + 1 };
  }
  // A save over an unpublishing whose answer was lost: the stored chapter is a draft, and nothing is said published.
  const done: Attempt = current.state === 'draft' ? { ...attempt, intent: 'draft' } : attempt;
  const late = await typed(ctx, attempt);
  // CH-077: a stored draft keeps its author writing, unless the save was asked for on the way out.
  if (guard.isOpen() && (late || (intent === 'draft' && !guard.isLeaving()))) {
    stay(ctx, attempt, current);
    if (late) {
      const title =
        done.intent === 'publish'
          ? t('chapters:editor.toast.publishedEarlier')
          : t('chapters:editor.toast.savedEarlier');
      showToast({ id: EARLIER, tone: 'warning', title });
    } else {
      // A question about leaving asked during the save has nothing left to ask.
      guard.saved();
      toastSaved(savedTitle(ctx, done.intent), true, '');
    }
    return undefined;
  }
  // #1050: what was typed is over the version this save's publish made, not the one it stored.
  finish(ctx, done, id, await keepTyped(ctx, attempt, id, current.version ?? 1));
  return undefined;
}

export async function writeChapter(
  ctx: ChapterWrite,
  intent: SaveIntent,
  content: ChapterContent,
  { access, toNobody }: { access?: PublishAccessBody | undefined; toNobody: boolean },
) {
  const { chapter, basePath, form, choice, setOpen, dispatch, localDraft, queryClient, navigate } = ctx;
  setOpen(null);
  // Also takes back what was said about an earlier publish.
  // What was left unsaved by the last save goes with this one.
  closeToast(EARLIER);
  dispatch({ type: 'saveStarted', kind: intent });
  ctx.fromRef.current = intent === 'draft' && chapter?.state !== 'published' ? 'draft' : 'main';
  const mark = ctx.markSave();
  // The chosen readers stay with the history entry, so a form read again never preselects all signed-in instead.
  if (chapter && access)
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
  // Whatever the save ends with (stored, a conflict, no answer), the other pages' copies are old.
  dropCopies(queryClient, chapter?.id ?? '');
  // #715: the text is in the browser before the request leaves it.
  localDraft.writeNow({ name, description, mainModelId, subModels, mainAreas, content });
  const attempt: Attempt = { intent, body, content, mark, access, toNobody };
  const { outcome, older } = await store(ctx, body);
  if (!outcome.stored) return notStored(ctx, attempt, outcome, older);
  // The chapter's own id: the opened one's, else the one the create or the save named.
  const id = chapter?.id ?? older?.id ?? outcome.stored.id!;
  const { stored } = outcome;
  let unsettled: (() => Promise<void>) | undefined;
  try {
    unsettled = await afterStore(ctx, attempt, id, stored);
  } catch (error) {
    await storedOnly(ctx, attempt, id, stored, error);
  }
  // Outside the try: a failure while saying it is not one of the publish.
  await unsettled?.();
}

export async function removeChapter(ctx: ChapterWrite) {
  const { chapter, basePath, events, guard, localDraft, queryClient, t, dispatch, setOpen } = ctx;
  if (!chapter?.id) return;
  dispatch({ type: 'deleteStarted' });
  ctx.fromRef.current = 'delete';
  let sent = false;
  try {
    const version = await nextVersion(
      () => getChapter(chapter.id!),
      chapter.version,
      ctx.unknownRef.current,
      ctx.lostRef.current,
    );
    sent = true;
    await deleteChapter(chapter.id, { version });
    dropCopies(queryClient, chapter.id);
    void queryClient.invalidateQueries({ queryKey: getListChaptersQueryKey() });
    events.emit('content:changed', { kind: 'chapter', id: chapter.id });
    showToast({ tone: 'success', title: t('chapters:editor.toast.deleted', { name: chapter.name ?? '' }) });
    localDraft.clear({ offered: true });
    guard.release(hrefs.list(basePath));
  } catch (error) {
    dispatch({ type: 'ended' });
    if (!guard.isOpen()) {
      const outcome = failureOutcome(error);
      const refused =
        isApiError(error) && error.status === 404 ? ctx.problemText(error) : t('chapters:editor.left.notDeleted');
      const title = !sent || outcome === 'refused' ? refused : t('chapters:editor.left.deleteUnknown');
      if (outcome) warnLeft(title, chapter.name ?? '');
    } else if (isApiError(error) && error.code === 'VERSION_CONFLICT')
      await openConflict(ctx, null, !sent, undefined, error);
    else {
      setOpen(null);
      const of = sent && failureOutcome(error) === 'unanswered' ? 'delete-unknown' : 'delete';
      dispatch({ type: 'failed', failure: { error, of } });
    }
  }
}
