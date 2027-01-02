// One save of the quiz editor (#553), after its check: the storing (@mish/remote-kit/store-item), the publish, and what
// the editor makes of each end: notices, the copy kept in the browser and the address. No hooks here.
import type { Dispatch, RefObject } from 'react';
import { isApiError, publishSaved, savedBy, type SavedBy } from '@mish/api-client';
import {
  createQuiz,
  getQuizWithAnswers,
  publishQuiz,
  updateQuiz,
  type QuizInput,
  type QuizWithAnswers,
} from '@mish/api-client/quizzes';
import type { TFunction } from '@mish/i18n';
import { toastSaved, warnLeft, warnLeftStore } from '@mish/remote-kit/save';
import { storeItem, type StoreOutcome } from '@mish/remote-kit/store-item';
import type { useLeaveGuard } from '@mish/ui/leave-guard';
import type { useLocalDraft } from '@mish/ui/local-draft';
import { SAME_PAGE_STATE } from '@mish/ui/page';
import { closeToast, showToast } from '@mish/ui/toast';
import { hrefs } from '../routes';
import { serverFindings } from './check';
import { sameQuiz, withStoredIds, type Draft } from './draft';
import type { Intent, SaveAction, SaveButton } from './saveState';
import type { useQuizDraft } from './useQuizDraft';
import type { QuizSaveProps } from './useQuizSave';

/** The message that says what was typed during a save is not stored. */
const EARLIER = 'quiz-saved-earlier';

/** What one save works with. */
export interface QuizWrite {
  props: QuizSaveProps;
  form: ReturnType<typeof useQuizDraft>;
  guard: ReturnType<typeof useLeaveGuard>;
  localDraft: ReturnType<typeof useLocalDraft>;
  t: TFunction<'quiz-editor'>;
  dispatch: Dispatch<SaveAction>;
  invalidate: (id: string, keep?: boolean) => Promise<unknown>;
  pressedButtonRef: RefObject<SaveButton>;
}

/** A save on its way: what was sent, from which text. */
interface Attempt {
  intent: Intent;
  body: QuizInput;
  button: SaveButton;
  /** The text the body was made of. */
  from: Draft;
}

/** True once something was typed after the body was sent. */
const typed = ({ form }: QuizWrite, { from }: Attempt) =>
  JSON.stringify(form.draftRef.current) !== JSON.stringify(from);

export function refuseSave({ dispatch }: QuizWrite, intent: Intent) {
  dispatch({ type: 'saveRefused', intent });
}

/** The form goes on over the stored quiz; a new one takes the address of its edit page. */
function goOn({ props, guard }: QuizWrite, saved: QuizWithAnswers) {
  props.onStay(saved);
  if (props.quiz) return;
  props.onCreated(saved.id!);
  guard.replace(hrefs.edit(props.basePath, saved.id!), SAME_PAGE_STATE);
}

/**
 * The editor stays open: the saved version is the stored state, what was typed since `from` was sent is unsaved. A new
 * quiz takes the address of its edit page.
 */
function stay(ctx: QuizWrite, attempt: Attempt, saved: QuizWithAnswers) {
  void ctx.invalidate(saved.id!, true);
  ctx.form.stayedAfterSave(attempt.from, attempt.body, saved);
  goOn(ctx, saved);
  ctx.dispatch({ type: 'saveEnded' });
}

/**
 * For an editor that goes: stores what was typed while saving as unsaved work of the saved quiz, so that the quiz
 * offers it on its next opening. Without typing, or when that does not work, the local record goes.
 */
async function keepTyped(ctx: QuizWrite, attempt: Attempt, saved: QuizWithAnswers) {
  const { form, localDraft } = ctx;
  const version = saved.version!;
  const text = withStoredIds(form.draftRef.current, attempt.body, saved);
  const kept = typed(ctx, attempt) && (await localDraft.keep({ id: saved.id!, version, body: text }));
  if (!kept) localDraft.clear({ saved: true });
  return kept;
}

function store(ctx: QuizWrite, body: QuizInput) {
  const { props, form, guard, localDraft } = ctx;
  return storeItem<QuizInput, QuizWithAnswers>({
    body,
    target: props.quiz,
    memory: { create: props.createRef, lost: props.lostRef, unknownPublish: props.unknownRef },
    // The answer carries the ids the server assigned (R41, QZ-037): the editor starts from it, never from its own ids.
    create: (input, key) => {
      // The local draft takes the open create along: a reload, or a new form, repeats it instead of creating.
      void localDraft.keep();
      return createQuiz(input, { headers: { 'Idempotency-Key': key } });
    },
    read: (id) => getQuizWithAnswers(id),
    update: (id, input) => updateQuiz(id, input),
    holds: (saved) => sameQuiz(saved, body),
    // #646: the create had older text.
    onOlderCreate: (found) => {
      if (!guard.isOpen()) return;
      form.findOlderCreate(found);
      goOn(ctx, found);
    },
  });
}

/** Who saved, where the refusal says it. */
function known(error: unknown): { by?: SavedBy } {
  const by = savedBy(error);
  return by.who === 'other' ? {} : { by };
}

type Failed = Extract<StoreOutcome<QuizWithAnswers>, { sent: boolean }>;

/** Nothing was stored, or it is not known: the text stays, and the author hears which. */
async function notStored(ctx: QuizWrite, attempt: Attempt, outcome: Failed) {
  const { form, guard, localDraft, t, dispatch } = ctx;
  const { failure, error, sent, found } = outcome;
  const { body, button, intent } = attempt;
  const keepText = () => localDraft.keep(found && { id: found.id!, version: found.version! });
  dispatch({ type: 'saveEnded' });
  if (!guard.isOpen()) {
    // #584: nothing on screen shows the failure any more. Without an answer the quiz may be saved all the same.
    const texts = {
      notSaved: t('quiz-editor:left.notSaved'),
      saveUnknown: t('quiz-editor:left.saveUnknown'),
      saveConflict: t('quiz-editor:left.saveConflict'),
    };
    const kept = await keepText();
    warnLeftStore(outcome, texts, kept ? t('quiz-editor:left.draft', { name: body.name }) : body.name);
  } else if (failure.known === 'conflict') {
    const kept = await keepText();
    const conflict = { about: 'write', from: button, moved: !sent, kept, ...known(error) } as const;
    dispatch({ type: 'conflictMet', conflict });
  } else if (failure.known === 'refused') {
    const refusedBy = serverFindings(failure.reasons, failure.code);
    form.showRefused(refusedBy);
    dispatch({ type: 'saveFailed', error });
    refuseSave(ctx, intent);
  } else dispatch({ type: 'saveFailed', error });
}

/** The quiz is saved; publishing met someone else's change, or its result could not be read. */
async function publishUnsettled(
  ctx: QuizWrite,
  attempt: Attempt,
  saved: QuizWithAnswers,
  unknown: boolean,
  error: unknown,
) {
  const { props, guard, localDraft, t, dispatch } = ctx;
  void ctx.invalidate(saved.id!, true);
  dispatch({ type: 'saveEnded' });
  if (unknown) props.unknownRef.current = saved.version ?? 1;
  if (!guard.isOpen()) {
    // Unknown also when the quiz was deleted meanwhile, so nothing says it is saved.
    const title = unknown ? t('quiz-editor:publishUnknown.title') : t('quiz-editor:publishConflict.title');
    return warnLeft(title, attempt.body.name);
  }
  // A new quiz's text is on the server; a stored one's is kept for the version the author may load next.
  if (props.quiz) await localDraft.keep();
  dispatch({ type: 'conflictMet', conflict: { about: 'publish', unknown, ...known(error) } });
}

/** The quiz as published; when that did not settle, what is then to say about it. */
async function publish(ctx: QuizWrite, attempt: Attempt, stored: QuizWithAnswers) {
  const id = stored.id ?? '';
  const version = stored.version ?? 1;
  let refusal: unknown;
  const outcome = await publishSaved(
    () => publishQuiz(id, { version }),
    () => getQuizWithAnswers(id),
    version,
    (error) => (refusal = error),
  );
  if (outcome === 'published') return { ...stored, state: 'published' as const, version: version + 1 };
  if (!ctx.guard.isOpen()) await keepTyped(ctx, attempt, stored);
  else if (!ctx.props.quiz) stay(ctx, attempt, stored);
  return () => publishUnsettled(ctx, attempt, stored, outcome === 'unknown', refusal);
}

/** Saved (and published): the editor stays (a draft, or text typed meanwhile), or goes to the quiz's page. */
async function finish(ctx: QuizWrite, attempt: Attempt, current: QuizWithAnswers) {
  const { props, guard, t } = ctx;
  const { intent, body } = attempt;
  const id = current.id ?? '';
  // Who sees the quiz published just now, as the detail says it after its "Publikovat".
  const seenBy = body.chapterId ? t('quiz-editor:toast.seenBy.chapter') : t('quiz-editor:toast.seenBy.everybody');
  const late = typed(ctx, attempt);
  // QZ-090: a stored draft keeps its author writing, unless the save was asked for on the way out.
  const draft = intent === 'save' && props.quiz?.state !== 'published';
  if (guard.isOpen() && (late || (draft && !guard.isLeaving()))) {
    stay(ctx, attempt, current);
    if (!late) {
      // A question about leaving asked during the save has nothing left to ask.
      guard.saved();
      return toastSaved(props.quiz ? t('quiz-editor:toast.saved') : t('quiz-editor:toast.created'), true, '');
    }
    const title = intent === 'publish' ? t('quiz-editor:toast.publishedEarlier') : t('quiz-editor:toast.savedEarlier');
    return showToast({
      id: EARLIER,
      tone: 'warning',
      title,
      ...(intent === 'publish' ? { description: seenBy } : null),
    });
  }
  void ctx.invalidate(id);
  const keeps = await keepTyped(ctx, attempt, current);
  const title =
    intent === 'publish'
      ? t('quiz-editor:toast.published')
      : props.quiz
        ? t('quiz-editor:toast.saved')
        : t('quiz-editor:toast.created');
  // For an author who has left, the message also names the quiz.
  const which = keeps ? t('quiz-editor:left.draft', { name: body.name }) : body.name;
  if (intent === 'publish') {
    const description = guard.isOpen() ? seenBy : `${which} · ${seenBy}`;
    showToast({ tone: 'success', title, description });
  } else toastSaved(title, guard.isOpen(), which);
  guard.release(hrefs.detail(props.basePath, id));
}

/**
 * Stored, only publishing failed (or was refused): the editor goes on from the stored version with the server's findings
 * at the questions; a second save from the old one would meet VERSION_CONFLICT or a duplicate quiz.
 */
async function storedOnly(ctx: QuizWrite, attempt: Attempt, stored: QuizWithAnswers & { id: string }, error: unknown) {
  const { props, form, guard, localDraft, t, dispatch } = ctx;
  dispatch({ type: 'saveEnded' });
  // Deleted since the save: the edit page reads it and says so.
  const gone = isApiError(error) && error.status === 404;
  const failures = isApiError(error) && error.errors?.length ? serverFindings(error.errors, error.code, 'publish') : [];
  if (guard.isOpen() && !gone) {
    stay(ctx, attempt, stored);
    form.showRefused(failures);
    dispatch({ type: 'publishFailed', found: failures.length > 0 });
    if (typed(ctx, attempt)) showToast({ id: EARLIER, tone: 'warning', title: t('quiz-editor:toast.savedEarlier') });
    return;
  }
  void ctx.invalidate(stored.id);
  if (gone) localDraft.clear({ offered: true });
  else await keepTyped(ctx, attempt, stored);
  // #574: the editor was left meanwhile. The author stays where they are.
  if (!guard.isOpen()) {
    const title = gone ? t('quiz-editor:reloadFailed.gone') : t('quiz-editor:publishFailed.title');
    return warnLeft(title, attempt.body.name);
  }
  guard.release(hrefs.edit(props.basePath, stored.id), undefined, true);
}

export async function writeQuiz(ctx: QuizWrite, intent: Intent, body: QuizInput) {
  const { props, form, localDraft, dispatch } = ctx;
  const published = props.quiz?.state === 'published';
  const button = intent === 'save' && !published ? 'draft' : 'main';
  ctx.pressedButtonRef.current = button;
  // Also takes back what was said about an earlier publish.
  // What was left unsaved by the last save goes with this one.
  closeToast(EARLIER);
  dispatch({ type: 'saveStarted', intent });
  // Whatever the save ends with (stored, a conflict, no answer), the other pages' copies are old.
  if (props.quiz) void ctx.invalidate(props.quiz.id!, true);
  const attempt: Attempt = { intent, body, button, from: form.draftRef.current };
  // #715: the text is in the browser before the request leaves it.
  localDraft.writeNow(attempt.from);
  const outcome = await store(ctx, body);
  if (!outcome.stored) return notStored(ctx, attempt, outcome);
  const { stored } = outcome;
  let current: QuizWithAnswers | Awaited<ReturnType<typeof publish>> = stored;
  try {
    if (intent === 'publish' && !published) current = await publish(ctx, attempt, stored);
    if (typeof current !== 'function') await finish(ctx, attempt, current);
  } catch (error) {
    // The server's answer to a save names the quiz.
    await storedOnly(ctx, attempt, stored as QuizWithAnswers & { id: string }, error);
  }
  // Outside the try: a failure while saying it is not one of the publish.
  if (typeof current === 'function') await current();
}
