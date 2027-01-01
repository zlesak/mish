// The requests of a model's save and the reading of their answers: the wait for an operation, the create, the edit and
// what is read after either had no answer. No state of the page is changed here.
import type { RefObject } from 'react';
import {
  ApiError,
  createdItem,
  followOperation,
  isStored,
  isUnanswered,
  publishedAt,
  sendCreate,
  sendSave,
  type LostSave,
  type OpenCreate,
} from '@mish/api-client';
import {
  createModel,
  updateModel,
  type AreaMapping,
  type Model,
  type ModelInput,
  type ModelPictureInput,
} from '@mish/api-client/models';
import { getOperation, type Operation } from '@mish/api-client/operations';
import { holdsDetails, holdsPicture, type detailsOf } from './details';
import { sameAsStored, sameStoredFiles, type ApiFileNode, type buildTree } from './files';
import { refusedPicture, writeWithPicture } from './pictureSave';
import { readModel, type Unsettled } from './saveRequests';
import type { SaveState } from './saveState';
import { mainFileOf, type ModelPicture, type PictureShot } from './useModelPicture';

export const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

const createUnknown = { type: 'about:blank', title: 'CREATE_UNKNOWN', status: 500, code: 'CREATE_UNKNOWN' };

type Details = ReturnType<typeof detailsOf>;
type Built = ReturnType<typeof buildTree>['tree'];

/** What a save leaves behind for the next one, while its end is not known. */
export interface ModelSaveMemory {
  /** A create without an answer: the next save repeats it instead of creating a second model (#646). */
  createRef: RefObject<OpenCreate<ModelInput> | undefined>;
  /** A save without an answer: the next one first reads whether it was stored. */
  lostRef: RefObject<LostSave<Model> | undefined>;
  /**
   * New files sent with saves whose end is not known, the latest last: what was sent, to take over once the server
   * holds one of them. A save without an answer does not forget an earlier one that is still being processed.
   */
  unsettledRef: RefObject<readonly Unsettled[]>;
}

/** The end of a create's or an edit's processing, as far as the stream tells it. */
export async function followToEnd(operation: Operation, progressed: (operation: Operation) => void) {
  progressed(operation);
  if (TERMINAL.has(operation.state)) return operation;
  const end = await followOperation(operation.id, { onOperation: progressed });
  const last = end.operation ?? operation;
  progressed(last);
  return last;
}

const create = (body: ModelInput, open: ModelSaveMemory['createRef']) =>
  sendCreate(
    (input, key) => createModel(input, { headers: { 'Idempotency-Key': key } }),
    body,
    open,
    // #737: a create's answer is its operation.
    getOperation,
  );

/** Creates the model; a create refused for its picture alone goes once more without it, after `withoutPicture`. */
export async function sendNewModel(
  input: ModelInput,
  open: ModelSaveMemory['createRef'],
  withoutPicture: () => void,
): Promise<Operation> {
  const made = await create(input, open).catch((error: unknown) => {
    if (!input.picture || !refusedPicture(error, true)) throw error;
    withoutPicture();
    const { picture: _, ...rest } = input;
    return create(rest, open);
  });
  return made.created;
}

/**
 * #646: an earlier create had no answer and the form holds other content by now. It is sent again as it was; returns the
 * model it made, or nothing when its processing failed and removed it.
 */
export async function modelOfEarlierCreate(
  first: OpenCreate<ModelInput>,
  open: ModelSaveMemory['createRef'],
  wait: (operation: Operation) => Promise<Operation>,
): Promise<Model | undefined> {
  const operation = await wait((await create(first.body, open)).created);
  if (operation.state === 'failed') return void (open.current = undefined);
  if (operation.state !== 'succeeded') throw new ApiError(createUnknown);
  return createdItem(open, () => readModel(operation.resource!.id!));
}

/** The model after a save without an answer; nothing can be told while its new files are processed. */
async function readAfterSave(modelId: string, over: number, files: boolean) {
  const found = await readModel(modelId);
  if (files && found.version !== over && found.processingState === 'processing')
    throw new ApiError({ type: 'about:blank', title: 'Processing', status: 409, code: 'MODEL_PROCESSING' });
  return found;
}

/**
 * #563: an earlier publish or save without an answer may have been stored (also later than the read after it). The model
 * to go on from, when it turns out to be stored; throws when the model cannot be read.
 */
export async function storedSince(
  stored: Model,
  earlier: { lost: LostSave<Model> | undefined; publish: SaveState['unanswered'] },
  filesUnknown: boolean,
): Promise<Model | undefined> {
  const { lost, publish } = earlier;
  const found = await readAfterSave(stored.id!, lost?.version ?? 0, lost !== undefined && filesUnknown);
  if (lost && isStored(found, lost)) return found;
  if (publish && publishedAt(found, publish.version)) return { ...stored, state: found.state, version: found.version };
  return undefined;
}

/** What an edit sends. */
export interface ModelEdit {
  /** The model the edit goes over. */
  stored: Model;
  details: Details;
  /** The new files; null when they did not change. */
  tree: ApiFileNode | null;
  /** MOD-031: the dialog's assignment of removed areas, only with the files it was made for. */
  areaMapping: AreaMapping[];
  /** The files as the form holds them. */
  built: Built;
  /** The picture is all there is to save. */
  only: boolean;
}

const putOf =
  ({ stored, details, tree, areaMapping }: ModelEdit) =>
  (pictured: ModelPictureInput | undefined, from = stored.model) =>
    updateModel(
      stored.id!,
      {
        ...details,
        version: stored.version ?? 1,
        ...(tree ? { files: tree } : {}),
        ...(tree && areaMapping.length > 0 ? { areaMapping } : {}),
        // Without files the server is told which ones the picture was drawn from.
        ...(pictured
          ? {
              picture: tree
                ? pictured
                : { ...pictured, source: { modelFileId: from!.id!, mainTextureFileId: mainFileOf(from!) } },
            }
          : {}),
      },
      { headers: { 'Idempotency-Key': crypto.randomUUID() } },
    );

/** Whether a stored model holds what an edit sends. A failed processing leaves the files as they were. */
const holds =
  ({ stored, details, tree, built }: ModelEdit, picture: { shot: PictureShot }) =>
  (found: Model) =>
    holdsDetails(found, details) &&
    (tree !== null || holdsPicture(found, picture.shot.input)) &&
    (sameAsStored(built, found.model) || (tree !== null && sameStoredFiles(found.model, stored.model)));

/**
 * The edit of a stored model with its picture. `picture.shot` is what goes with it and is replaced when that changes on
 * the way. #583: an edit without an answer that turned out to be stored counts as the finished operation.
 */
export async function sendEdit(
  edit: ModelEdit,
  picture: { shot: PictureShot },
  drawing: Pick<ModelPicture, 'drawFrom' | 'forget'>,
  memory: Pick<ModelSaveMemory, 'lostRef' | 'unsettledRef'>,
  record: Unsettled | undefined,
): Promise<Operation> {
  const { stored, tree, built, only } = edit;
  const { lostRef, unsettledRef } = memory;
  const over = stored.version ?? 1;
  const send = () =>
    writeWithPicture({
      shot: picture.shot,
      files: tree !== null,
      version: stored.version!,
      only,
      put: putOf(edit),
      read: () => readModel(stored.id!),
      redraw: drawing.drawFrom,
      forget: drawing.forget,
      onShot: (next) => (picture.shot = next),
    }).catch((error: unknown) => {
      // A refused save stored nothing: what earlier ones left to look for stays.
      if (!isUnanswered(error)) unsettledRef.current = unsettledRef.current.filter((held) => held !== record);
      throw error;
    });
  const sent = { version: over, state: stored.state, holds: holds(edit, picture) };
  const read = () => readAfterSave(stored.id!, over, tree !== null);
  const result = await sendSave<Model, Operation>(send, read, sent, lostRef);
  if (!('processingState' in result)) return result;
  const state = sameAsStored(built, result.model) ? 'succeeded' : 'failed';
  return { state, resource: { id: stored.id! } } as Operation;
}
