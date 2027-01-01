// The steps of one save of a model's form, joined: the picture, what an earlier save left unknown, the create or the
// edit, its processing, the publish and what a failure leaves. No hooks: the page's part is `SavePage` (savePage.ts).
import {
  createdItem,
  isApiError,
  sameContent,
  failureOutcome,
  type LostSave,
  savedBy,
  type SavedBy,
} from '@mish/api-client';
import { failureOf } from '@mish/remote-kit/store-item';
import type { AreaMapping, Model } from '@mish/api-client/models';
import type { Operation } from '@mish/api-client/operations';
import type { detailsOf } from './details';
import { sameAsStored, toApiTree, toStoredTree, type ApiFileNode, type buildTree, type FileEntry } from './files';
import { isPictureNotSaved, pictureAfterFiles, pictureNotSaved, taken } from './pictureSave';
import { leftNews, tellLeft, type Reached } from './saveFailure';
import type { SavePage } from './savePage';
import { publishVersion, readModel } from './saveRequests';
import {
  followToEnd,
  TERMINAL,
  modelOfEarlierCreate,
  sendEdit,
  sendNewModel,
  storedSince,
  type ModelSaveMemory,
} from './saveSend';
import type { SaveState } from './saveState';
import type { ModelPicture, PictureShot } from './useModelPicture';

/** What the press that saves sends, as the form held it then. */
export interface Press {
  /** The model as the server holds it; absent for a new one. */
  model: Model | undefined;
  details: ReturnType<typeof detailsOf>;
  built: ReturnType<typeof buildTree>['tree'];
  entries: readonly FileEntry[];
  /** The files differ from the stored ones. */
  filesChanged: boolean;
  dirtyFields: boolean;
  dirtyForm: boolean;
  filesUnknown: boolean;
  /** A publish without an answer. */
  unanswered: SaveState['unanswered'];
  picture: Pick<ModelPicture, 'needed' | 'dirty' | 'forSave' | 'drawFrom' | 'forget'>;
}

/** One save on its way: how far it got, and what it goes on from. */
interface Attempt extends Reached {
  areaMapping: AreaMapping[];
  stored: Model | undefined;
  /** The new files it sends. */
  tree: ApiFileNode | null;
  /** The picture it takes with it, if one was to be made. */
  shot: PictureShot;
  /** The entries take over what the server holds; called only when the form stays on. */
  keepStored: (() => void) | undefined;
  /** #563: after a publish without an answer the model turned out to be changed by someone else. */
  changedByOthers: boolean;
  /** The save without an answer that this one found. */
  lostBefore: LostSave<Model> | undefined;
}

interface Save {
  press: Press;
  memory: ModelSaveMemory;
  page: SavePage;
  at: Attempt;
}

const progressed =
  ({ page, at }: Save) =>
  (operation: Operation) =>
    page.dispatch({ type: 'progressed', publish: at.publish, operation });

const wait = (save: Save) => (operation: Operation) => followToEnd(operation, progressed(save));

/** The model as this save left it on the server. */
function asSent({ press, at }: Save, modelId: string, published: boolean): Model {
  const { stored, shot } = at;
  const sent =
    stored ?? ({ id: modelId, ...press.details, version: 1, state: 'draft', model: toStoredTree(at.tree!) } as Model);
  const held = stored || !shot.input ? sent : { ...sent, ...taken(shot.input) };
  return published && held.state !== 'published'
    ? { ...held, state: 'published', version: (held.version ?? 1) + 1 }
    : held;
}

/** The form stays after what this save stored. */
function stay({ page, at }: Save, held: Model, keepFocus?: boolean) {
  at.keepStored?.();
  page.stay(held, keepFocus);
}

function done(save: Save, modelId: string, published: boolean, found?: Model) {
  const { page, at } = save;
  page.warnPicture(at.shot);
  if (!page.typed()) return page.finish(modelId, published);
  stay(save, found ?? asSent(save, modelId, published));
  page.savedEarlier(published);
}

function publishOwn({ page, at }: Save, modelId: string, own: number) {
  const wasPublished = at.stored?.state === 'published';
  return publishVersion(modelId, own, wasPublished, (found) => {
    // Still at the author's version: not published (yet). Any other version is not of this publish.
    at.changedByOthers = found !== undefined && found.version !== own;
    // Never for a published model: the read before the next save takes one version more as this publish.
    if (!wasPublished) page.dispatch({ type: 'publishUnanswered', version: own, known: found !== undefined });
  });
}

/** Publishes with nothing to save first. */
async function publishOnly(save: Save) {
  const { at } = save;
  const { id, state, version } = at.stored!;
  at.saved = state !== 'published';
  const found = await publishOwn(save, id!, version ?? 1);
  done(save, id!, true, found);
}

/** Draws and uploads the picture of the save. False when it was all there was to save and there is none. */
async function takePicture({ press, page, at }: Save) {
  const { picture, model, dirtyFields } = press;
  at.shot = await picture.forSave();
  // The picture was all there was to save: the form stays with it, and says why.
  const onlyPicture = model !== undefined && !dirtyFields && !at.shot.input && picture.dirty;
  if (!onlyPicture || (at.publish && at.stored!.state !== 'published')) return true;
  page.dispatch({ type: 'saveStopped' });
  page.sayNotSaved(pictureNotSaved(at.shot));
  return false;
}

/** The model could not be read before the write: nothing was sent. */
function notLookedUp({ press, memory, page, at }: Save, error: unknown) {
  const { unanswered, dirtyForm } = press;
  // So this is not "could not be saved": the result of the publish is still not known.
  page.dispatch({ type: 'saveStopped' });
  // An earlier save without an answer that could not be read stays unaccounted for (as in `storeItem`).
  const processing = isApiError(error) && error.code === 'MODEL_PROCESSING';
  const unread = memory.lostRef.current !== undefined && (processing || failureOutcome(error) !== 'refused');
  const told = { failure: failureOf(error, false, unread), sent: false };
  if (!unanswered) return page.isOpen() ? page.sayNotSaved(error) : page.toasts.warnNotSaved(told);
  page.dispatch({ type: 'publishUnanswered', version: unanswered.version, known: false });
  page.dispatch({ type: 'publishFailed', failure: { error } });
  if (page.isOpen()) return;
  if (dirtyForm) page.toasts.warnNotSaved(told);
  else if (at.publish) page.toasts.warnPublishLeft(undefined); // the read failed: nothing refused
}

/** Looks up what an earlier publish or save without an answer left. False when this press is done with. */
async function lookUpEarlier(save: Save) {
  const { press, memory, page, at } = save;
  const lost = memory.lostRef.current;
  const stored = at.stored!;
  let found: Model | undefined;
  try {
    found = await storedSince(stored, { lost, publish: press.unanswered }, press.filesUnknown);
  } catch (error) {
    notLookedUp(save, error);
    return false;
  }
  if (found) {
    at.stored = found;
    page.setModel(found);
  }
  page.dispatch({ type: 'publishLookedUp' });
  const goesOver = found ?? stored;
  // An earlier save without an answer stored this picture: it is used up, and nothing is wrong with it.
  if (at.shot.input && goesOver.pictureId === at.shot.input.pictureId) {
    at.shot = {};
    if (!at.publish && !press.dirtyFields) {
      done(save, goesOver.id!, false, goesOver);
      return false;
    }
  }
  return true;
}

/** Goes on over the model an earlier create turned out to have made. */
async function settleCreate(save: Save) {
  const { press, memory, page, at } = save;
  const found = await modelOfEarlierCreate(memory.createRef.current!, memory.createRef, wait(save));
  if (!found) return;
  // Over the version the create made: a later change by someone else is a conflict.
  at.stored = { ...found, version: 1 };
  at.tree = press.built && !sameAsStored(press.built, found.model) ? page.filesOver(found.model) : null;
  if (page.isOpen()) page.goOnFrom(at.stored);
}

const inputOf = ({ press, at }: Save) => ({
  ...press.details,
  files: at.tree!,
  ...(at.shot.input ? { picture: at.shot.input } : {}),
});

/** Sends the create or the edit. Null when a refused picture was all there was to save, and publishing goes on. */
async function send(save: Save): Promise<Operation | null> {
  const { press, memory, page, at } = save;
  const { picture, dirtyFields, entries } = press;
  // The stored model may have an origin the form didn't know of when the press read it (a create or a save without an
  // answer): cleared in the form, it is deleted there too (MOD-052).
  if (at.stored?.origin && !press.details.origin) press.details = { ...press.details, origin: null };
  const input = inputOf(save);
  // The version of the author's content (#564): a created model starts at 1, updateModel adds exactly one and the
  // processing none. Publishing it meets VERSION_CONFLICT after any other change.
  const over = at.stored;
  if (over && at.tree) at.tree = page.filesOver(await page.storedFiles(over));
  const record = over && at.tree ? { sent: entries, tree: at.tree } : undefined;
  if (record) memory.unsettledRef.current = [...memory.unsettledRef.current, record];
  at.sent = true;
  const edit = over && {
    stored: over,
    details: press.details,
    tree: at.tree,
    areaMapping: at.areaMapping,
    built: press.built,
    only: press.model !== undefined && !dirtyFields,
  };
  const sending = edit
    ? sendEdit(edit, at, picture, memory, record)
    : sendNewModel(input, memory.createRef, () => {
        picture.forget();
        at.shot = { failed: true };
      });
  return sending.catch((error: unknown) => {
    // A draft whose picture was all there was to save, and refused, is published without it.
    if (isPictureNotSaved(error) && at.publish && at.stored!.state !== 'published') return null;
    throw error;
  });
}

/** What the server holds once the processing succeeded. Returns the model's id. */
function takeStored(save: Save, operation: Operation, over: Model | undefined) {
  const { press, page, at } = save;
  const { tree } = at;
  if (tree) at.keepStored = () => page.takeOver(press.entries, tree);
  const modelId = operation.resource?.id ?? at.stored?.id ?? '';
  if (!at.stored) {
    at.created = modelId;
    return modelId;
  }
  at.saved = true;
  // A later save names the sent files as stored ones and sends them again only when they change once more.
  if (tree) {
    const next = toStoredTree(tree);
    const held = over?.model ? pictureAfterFiles(at.stored, over.model, next, at.shot.input) : at.stored;
    at.stored = { ...held, model: next };
    page.setModel(at.stored);
    page.dispatch({ type: 'filesUnknown', unknown: false });
  }
  return modelId;
}

/** Follows the accepted write to its end, then publishes if asked. `repeated`: an earlier create was open. */
async function processed(save: Save, first: Operation, repeated: boolean) {
  const { press, memory, page, at } = save;
  const over = at.stored;
  // The version the author's content is at after this write.
  const version = over ? (over.version ?? 1) + 1 : 1;
  at.processing = first.state;
  if (at.stored) {
    at.accepted = true;
    // #563: the form goes on from the raised version whatever happens next; the files change only when processed.
    const pictured = !at.tree && at.shot.input ? taken(at.shot.input) : {};
    at.stored = { ...at.stored, ...press.details, version, ...pictured };
    page.setModel(at.stored);
    if (at.tree) page.dispatch({ type: 'filesUnknown', unknown: true });
  }
  const operation = await wait(save)(first);
  at.processing = operation.state;
  // #646: an unchanged repeat of a create without an answer: the model it made may have been deleted since.
  if (!at.stored && repeated && operation.state === 'succeeded') {
    const id = operation.resource!.id!;
    await createdItem(memory.createRef, () => readModel(id));
  }
  // #524: the key lasts until the create's outcome is known, not only until it is accepted: after a failed
  // processing the same key would be answered with the failed operation.
  if (!at.stored && TERMINAL.has(operation.state)) memory.createRef.current = undefined;
  if (TERMINAL.has(operation.state)) memory.unsettledRef.current = [];
  // A failed processing leaves the files as they were before this save.
  if (operation.state === 'failed') page.dispatch({ type: 'filesUnknown', unknown: press.filesUnknown });
  if (operation.state !== 'succeeded') throw operation.error ?? new Error('model-processing did not succeed');
  const modelId = takeStored(save, operation, over);
  // A published model stays published after an update: nothing more to do.
  if (at.publish && at.stored?.state !== 'published') {
    const found = await publishOwn(save, modelId, version);
    if (found) return done(save, modelId, true, found);
  }
  done(save, modelId, at.publish);
}

/** The write of the save, from the repeated create to the end. */
async function write(save: Save) {
  const { press, memory, at } = save;
  const { model, dirtyFields } = press;
  const input = inputOf(save);
  const open = memory.createRef.current;
  if (!at.stored && open && !sameContent(open.body, input)) {
    at.sent = true;
    await settleCreate(save);
  }
  // Publishing an unchanged draft (e.g. after a failed publish) is only the publish.
  if (model !== undefined && at.publish && !dirtyFields && !at.shot.input) return publishOnly(save);
  const first = await send(save);
  if (!first) return publishOnly(save);
  return processed(save, first, open !== undefined);
}

/** Who saved, where the refusal says it. */
function known(error: unknown): { by?: SavedBy } {
  const by = savedBy(error);
  return by.who === 'other' ? {} : { by };
}

/** The model this save created is there (a draft holding the uploads), only publishing it failed. */
function createdOnly(save: Save, created: string, changed: boolean, error: unknown) {
  const { page } = save;
  // The form goes on from it, so that a second "Publikovat" only publishes and never creates it again.
  page.changed(created);
  if (!page.isOpen()) return;
  const late = page.typed();
  stay(save, asSent(save, created, false), late || changed);
  if (late) page.savedEarlier(false);
  if (changed) return page.dispatch({ type: 'conflictMet', saved: true, ...known(error) });
  page.dispatch({ type: 'publishFailed', failure: { error, edited: true } });
  page.readPublishTarget(created, 1);
}

/** Says on the form what failed, over the stored model. */
async function notCreated({ page, at }: Save, changed: boolean, error: unknown) {
  const { accepted, saved, stored } = at;
  if (accepted || saved) page.changed(stored!.id!);
  if (page.isOpen()) at.keepStored?.();
  if (changed) page.dispatch({ type: 'conflictMet', saved: accepted, ...known(error) });
  else if (saved) {
    page.dispatch({ type: 'publishFailed', failure: { error, edited: accepted } });
    if (accepted && page.isOpen()) page.readPublishTarget(stored!.id!, stored!.version!);
  } else if (!stored || !(await page.fileGone(error, stored, at.tree))) page.dispatch({ type: 'saveFailed', error });
}

async function failed(save: Save, error: unknown) {
  const { press, memory, page, at } = save;
  const { created, saved, accepted, processing } = at;
  page.dispatch({ type: 'saveStopped' });
  // The model is stored by now, without its picture: said with whatever else failed.
  if (created !== null || saved || (accepted && processing !== 'failed')) page.warnPicture(at.shot);
  // The model of an earlier create is gone, and with it the use of these uploads: the browser still has the files.
  if (isApiError(error) && error.code === 'CREATE_STALE' && page.isOpen()) page.sendFilesAgain();
  // The files of a save without an answer are sent again, and may be processing until then.
  if (at.tree && memory.lostRef.current) page.dispatch({ type: 'filesUnknown', unknown: true });
  page.dispatch({ type: 'filesFailed', failed: accepted && processing === 'failed' });
  if (!page.isOpen()) {
    const before = { dirtyForm: press.dirtyForm, published: press.model?.state === 'published' };
    const news = leftNews(at, before, error);
    // Nothing else is said or shown either.
    if (news === 'nothing') return;
    // A create stays open while its end is not known; so does a write lost just now whose check met the ended sign-in.
    const open = at.stored
      ? memory.lostRef.current !== at.lostBefore && failureOutcome(error) === null
      : memory.createRef.current !== undefined;
    tellLeft(news, { error, sent: at.sent, failure: failureOf(error, at.sent, open) }, page.toasts, page.leftTexts);
  }
  const changed = at.changedByOthers || (isApiError(error) && error.code === 'VERSION_CONFLICT');
  if (created !== null) return createdOnly(save, created, changed, error);
  await notCreated(save, changed, error);
}

/** Saves, and publishes if asked. */
export async function writeModel(
  press: Press,
  { publish, areaMapping }: { publish: boolean; areaMapping: AreaMapping[] },
  memory: ModelSaveMemory,
  page: SavePage,
) {
  // Whatever the save ends with (stored, a conflict, no answer), the other pages' copies are old.
  page.dropCopies(press.model?.id);
  page.dispatch({ type: 'saveStarted', publish });
  const at: Attempt = {
    publish,
    areaMapping,
    stored: press.model,
    // An edit sends the tree only when the files changed (#244): kept stored files are named by their ids (MOD-022).
    tree: press.built && (press.model === undefined || press.filesChanged) ? toApiTree(press.built) : null,
    shot: {},
    sent: false,
    accepted: false,
    processing: undefined,
    saved: false,
    created: null,
    keepStored: undefined,
    changedByOthers: false,
    lostBefore: memory.lostRef.current,
  };
  const save: Save = { press, memory, page, at };
  // No wait where there is nothing to wait for: the request of a plain save leaves with the press.
  if (press.picture.needed && !(await takePicture(save))) return;
  try {
    // #563: an earlier publish or save without an answer may have been stored (also later than the read after it).
    if (at.stored && (press.unanswered || memory.lostRef.current) && !(await lookUpEarlier(save))) return;
    await write(save);
  } catch (error) {
    await failed(save, error);
  }
}
