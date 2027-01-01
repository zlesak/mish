// What a pressed save button does before anything is written: the take-over of files an earlier save left unsettled,
// the question about the impact of new files, and a press that waits until the form holds them.
import { useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { answerWithin, isApiError, isStored, isUnanswered, publishedAt, type LostSave } from '@mish/api-client';
import { previewModelImpact, type Model } from '@mish/api-client/models';
import { sameStoredFiles, toStoredTree, type ApiFileNode, type buildTree, type FileEntry } from './files';
import type { FormFinding } from './files';
import { needsDialog, promotesOtherTexture } from './impact';
import { isFileGone, readModel, uploadAt, type Unsettled } from './saveRequests';
import type { SaveAction, SaveButton, SaveState } from './saveState';

const warningId = ({ code, fileKey }: FormFinding) => `${code} ${fileKey ?? ''}`;

/**
 * A press that goes on once the form has taken over what the server holds. `seen`: the warnings the author knew of
 * when they pressed "Publikovat".
 */
export type Resume = { publish: boolean; seen?: readonly string[] } | undefined;

const resumeAfter = (publish: boolean, warnings: readonly FormFinding[]): Resume => ({
  publish,
  seen: warnings.map(warningId),
});

export interface Waits {
  isOpen: () => boolean;
  /** The files and the picked ones as the press saw them, and as the form holds them now. */
  pressed: readonly [unknown, unknown];
  now: readonly [unknown, unknown];
  resumeRef: RefObject<Resume>;
  warnings: readonly FormFinding[];
}

/**
 * A file came or went while this press waited for the server: true, and the press goes on once the form holds what
 * it holds then. A form that was left takes no more files.
 */
export function overtook(publish: boolean, { isOpen, pressed, now, resumeRef, warnings }: Waits) {
  if (!isOpen() || (now[0] === pressed[0] && now[1] === pressed[1])) return false;
  resumeRef.current = resumeAfter(publish, warnings);
  return true;
}

/** What the steps before a write tell the page. */
export interface CheckPage {
  isOpen: () => boolean;
  dispatch: Dispatch<SaveAction>;
  /** The button whose press runs. */
  button: RefObject<SaveButton>;
}

/** What is known about the model's files besides the model. */
export interface KnownFiles {
  entries: readonly FileEntry[];
  /** A save without an answer. */
  lostRef: RefObject<LostSave<Model> | undefined>;
  unanswered: SaveState['unanswered'];
}

/**
 * A save or its preview refused because a file it names is not the model's any more (#695). A newer version on the
 * server than `held` is somebody else's change: the conflict, as when a stored file of the form is gone, which only
 * the current version helps with. Else the files are named. False for another refusal.
 */
export async function sayFileGone(
  { error, held, tree }: { error: unknown; held: Model; tree: ApiFileNode | null },
  { entries, lostRef, unanswered }: KnownFiles,
  { isOpen, dispatch, button }: CheckPage,
) {
  const gone = isApiError(error) ? (error.errors ?? []).filter(isFileGone) : [];
  if (gone.length === 0) return false;
  dispatch({ type: 'readStarted', button: button.current });
  let found: Model | undefined;
  let failure: unknown;
  try {
    found = await readModel(held.id!);
  } catch (readError) {
    failure = readError;
  }
  dispatch({ type: 'checkEnded' });
  if (!isOpen()) return false;
  // Without the model it cannot be told what to advise.
  if (!found) {
    dispatch({ type: 'saveFailed', error: failure });
    return true;
  }
  // A save of this form without an answer may have raised the version.
  const own =
    (lostRef.current && isStored(found, lostRef.current)) || (unanswered && publishedAt(found, unanswered.version));
  const ids = tree ? gone.map((e) => uploadAt(tree, e.pointer ?? '')) : [];
  const named = entries.filter((e) => e.uploadId && ids.includes(e.uploadId));
  if (!own && ((found.version ?? 1) > (held.version ?? 1) || named.some((e) => e.stored)))
    dispatch({ type: 'conflictMet', saved: false });
  else dispatch({ type: 'saveFailed', error: { code: 'FILE_GONE', files: named.map((e) => e.file.name).join(', ') } });
  return true;
}

export interface Settle {
  model: Model;
  unsettledRef: RefObject<readonly Unsettled[]>;
  resumeRef: RefObject<Resume>;
  setModel: Dispatch<SetStateAction<Model | undefined>>;
  takeOver: (sent: readonly FileEntry[], tree: ApiFileNode) => boolean;
}

/**
 * Reads whether the server holds the files of a save whose end was not known and takes them over. True when this
 * press is done with: it goes on by itself after the next render, or waits because a file left the form.
 */
export async function settle(
  publish: boolean,
  { model, unsettledRef, resumeRef, setModel, takeOver }: Settle,
  { isOpen, dispatch, button }: CheckPage,
) {
  dispatch({ type: 'readStarted', button: button.current });
  // eslint-disable-next-line mish/no-dropped-rejection -- unreadable: the caller keeps the save unsettled
  const found = await readModel(model.id!).catch(() => undefined);
  dispatch({ type: 'checkEnded' });
  if (!found || found.processingState === 'processing' || !isOpen()) return false;
  // Records with the same tree hold the same files: either will do.
  const held = unsettledRef.current.find(({ tree }) => sameStoredFiles(found.model, toStoredTree(tree)));
  if (!held) return false;
  const { sent, tree } = held;
  unsettledRef.current = [];
  // It is known now.
  dispatch({ type: 'filesSettled' });
  const { model: files, mainTexture, otherTextures } = found;
  setModel((held) => held && { ...held, model: files, mainTexture, otherTextures });
  if (!takeOver(sent, tree)) resumeRef.current = { publish };
  return true;
}

/** The edit whose impact is asked about. */
export interface AskedEdit {
  publish: boolean;
  model: Model;
  built: NonNullable<ReturnType<typeof buildTree>['tree']>;
  filesUnknown: boolean;
  publishUnknown: boolean;
}

export interface AskPage extends CheckPage {
  /** The files to send over the model `held`. */
  filesOver: (held: Model['model']) => ApiFileNode;
  /** The files the server holds for `held`. */
  storedFiles: (held: Model) => Promise<Model['model']>;
  /** A file came or went meanwhile: the press goes on after it. */
  overtaken: (publish: boolean) => boolean;
  save: (publish: boolean) => Promise<void>;
  fileGone: (error: unknown, held: Model, tree: ApiFileNode | null) => Promise<boolean>;
  sayLeftNotSaved: () => void;
}

/** Why the question about the impact got no answer: nothing was sent. */
async function notAsked(error: unknown, edit: AskedEdit, tree: ApiFileNode | null, page: AskPage) {
  const { model, filesUnknown, publishUnknown } = edit;
  const { dispatch, isOpen } = page;
  const setSaveError = (error: unknown) => dispatch({ type: 'saveFailed', error });
  // #563: a new file sent again while its earlier processing still runs is refused as an unknown upload.
  if (
    filesUnknown &&
    isApiError(error) &&
    error.errors?.some((e) => e.code === 'UPLOAD_UNKNOWN') &&
    // eslint-disable-next-line mish/no-dropped-rejection -- unreadable: the save error below is shown
    (await readModel(model.id!).catch(() => undefined))?.processingState === 'processing'
  )
    setSaveError({ code: 'MODEL_PROCESSING' });
  else if (await page.fileGone(error, model, tree)) return;
  else if (isApiError(error) && error.code === 'VERSION_CONFLICT' && isOpen())
    dispatch({ type: 'conflictMet', saved: false });
  // Nothing was sent, so after leaving (#584) it is certain that nothing was saved.
  else if (!isOpen()) page.sayLeftNotSaved();
  // Nothing was sent: an unanswered preview does not replace "the result of publishing is not known".
  else if (publishUnknown && isUnanswered(error)) dispatch({ type: 'publishFailed', failure: { error } });
  else setSaveError(error);
}

/**
 * MOD-019 (R63): before a file replacement of an existing model is saved, ask the server what it would break. The
 * preview reads the checked uploads directly, so it answers before anything is processed. An impact (broken
 * questions or links, removed areas, or areas relinked by more than a new texture file – MOD-032, S5) opens the
 * dialog; none saves straight away. A failed preview saves nothing (the teacher retries).
 */
async function askImpact(edit: AskedEdit, page: AskPage) {
  const { publish, model, built } = edit;
  const { dispatch, isOpen, button } = page;
  dispatch({ type: 'previewStarted', button: button.current });
  let tree: ApiFileNode | null = null;
  try {
    tree = page.filesOver(await page.storedFiles(model));
    const found = await answerWithin(previewModelImpact(model.id!, { files: tree }));
    // A file picked while the question was out: it is not in the answer, so the press goes on after it.
    if (page.overtaken(publish)) return;
    // #584: the question cannot be asked once the form was left, so nothing is sent.
    if (!needsDialog(found)) await page.save(publish);
    else if (isOpen())
      dispatch({
        type: 'impactAsked',
        impact: { publish, impact: found, promotes: promotesOtherTexture(built, model.model) },
      });
    else page.sayLeftNotSaved();
  } catch (error) {
    await notAsked(error, edit, tree, page);
  } finally {
    dispatch({ type: 'checkEnded' });
  }
}

export interface PressPage extends AskPage {
  /** There are files an earlier save left unsettled. */
  unsettled: () => boolean;
  settle: (publish: boolean) => Promise<boolean>;
}

/** The form as the press saw it. */
export interface Pressed {
  model: Model | undefined;
  built: ReturnType<typeof buildTree>['tree'];
  filesChanged: boolean;
  filesUnknown: boolean;
  publishUnknown: boolean;
}

/** A pressed save button on its way to the write. */
export async function pressSave(publish: boolean, form: Pressed, page: PressPage) {
  const { model, built, filesChanged, filesUnknown, publishUnknown } = form;
  if (model && page.unsettled() && (await page.settle(publish))) return;
  if (page.overtaken(publish)) return;
  if (!model || !built || !filesChanged) return page.save(publish);
  await askImpact({ publish, model, built, filesUnknown, publishUnknown }, page);
}

export interface Waiting {
  resumeRef: RefObject<Resume>;
  pending: number;
  checking: SaveState['checking'];
  blocked: boolean;
  checks: { errors: readonly FormFinding[]; warnings: readonly FormFinding[] };
  focusFile: (key: string) => void;
  onRefused: () => void;
  tryPublish: () => void;
  requestSave: (publish: boolean) => Promise<void>;
}

/** The render after the take-over: the press goes on with the form as it is now. */
export function usePressGoesOn(waiting: Waiting) {
  useEffect(() => {
    const { resumeRef, pending, checking, blocked, checks, focusFile, onRefused, tryPublish, requestSave } = waiting;
    const { errors, warnings } = checks;
    const resume = resumeRef.current;
    // A file that is still being checked or uploaded is waited for.
    if (!resume || pending > 0 || checking) return;
    resumeRef.current = undefined;
    // The author may have changed something while the server was read; a refused file is where the keyboard goes.
    if (blocked) {
      const refusedKey = errors.find((e) => e.fileKey)?.fileKey;
      if (refusedKey) focusFile(refusedKey);
      else if (errors.length > 0) onRefused();
    } else if (resume.publish && resume.seen && warnings.some((w) => !resume.seen!.includes(warningId(w))))
      tryPublish();
    else void requestSave(resume.publish);
  });
}
