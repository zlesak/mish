// What the form's save asks the server, and how the answers are read. No state of the form is changed here.
import { answerWithin, ApiError, failureOutcome } from '@mish/api-client';
import { getModel, publishModel, type Model } from '@mish/api-client/models';
import { sameStoredFiles, toStoredTree, type ApiFileNode, type FileEntry } from './files';

/** A read of the model is waited for no longer than a write (#715). */
export const readModel = (id: string) => answerWithin(getModel(id));

/** What a save with new files sent: the entries and the tree made of them. */
export interface Unsettled {
  sent: readonly FileEntry[];
  tree: ApiFileNode;
}

/** Published by a publish of `version` (which adds one), or already published at that version. */
export const publishedAt = (model: Model, version: number) =>
  model.state === 'published' && (model.version === version || model.version === version + 1);

/** The refusal the server would give, met before anything is sent. */
const refused = (code: 'MODEL_PROCESSING' | 'VERSION_CONFLICT') =>
  new ApiError({ type: 'about:blank', title: code, status: 409, code });

/** A refusal of one file of the tree: it is unknown to the server, or the file it replaces is not current. */
export const isFileGone = (e: { code: string; params?: object }) =>
  e.code === 'UPLOAD_UNKNOWN' ||
  (e.code === 'REPLACES_UPLOAD_INVALID' && (e.params as { reason?: string })?.reason === 'NOT_CURRENT_TEXTURE');

/** The upload of the node a field error's pointer leads to (`/files/relatedFiles/1/uploadId`); `/files` names none. */
export function uploadAt(tree: ApiFileNode, pointer: string): string | undefined {
  if (!pointer.endsWith('UploadId') && !pointer.endsWith('/uploadId')) return undefined;
  const steps = [...pointer.matchAll(/\/relatedFiles\/(\d+)/g)];
  return steps.reduce<ApiFileNode | undefined>((node, step) => node?.relatedFiles?.[Number(step[1])], tree)?.uploadId;
}

/**
 * The stored tree to send over. After a processing whose end is not known it is read, the form's may be old. A form
 * opened while a save was processed (#703) has the raised version and maybe the files from before it, which the version
 * check of a save cannot tell: it is read, and nothing is sent over files the form neither started from nor saved
 * itself, nor before they are known.
 */
export async function storedTreeOf(
  held: Model,
  form: { openedProcessing: boolean; filesUnknown: boolean; unsettled: () => readonly Unsettled[] },
) {
  if (!form.openedProcessing)
    // eslint-disable-next-line mish/no-dropped-rejection -- without an answer the held model is used
    return (form.filesUnknown ? await readModel(held.id!).catch(() => undefined) : undefined)?.model ?? held.model;
  const found = await readModel(held.id!);
  // Without files it is a draft whose first processing failed (it stays 'processing' for good) or still runs, and
  // then the server refuses the send itself.
  if (found.processingState === 'processing' && found.model) throw refused('MODEL_PROCESSING');
  const own = form.unsettled().some(({ tree }) => sameStoredFiles(found.model, toStoredTree(tree)));
  if (!own && !sameStoredFiles(found.model, held.model)) throw refused('VERSION_CONFLICT');
  return found.model;
}

/**
 * publishModel of `own`, the version the author's content is at. Without an answer (#563) the model is read again: it is
 * returned when the publish is stored, else `notStored` is told what was read and the publish's failure is thrown.
 */
export async function publishVersion(
  modelId: string,
  own: number,
  wasPublished: boolean,
  notStored: (found: Model | undefined) => void,
): Promise<Model | undefined> {
  try {
    await answerWithin(publishModel(modelId, { version: own }));
    return undefined;
  } catch (error) {
    if (failureOutcome(error) !== 'unanswered') throw error;
    // eslint-disable-next-line mish/no-dropped-rejection -- unreadable is not stored: the publish error is thrown
    const found = await readModel(modelId).catch(() => undefined);
    // An edit leaves a published model published: there one version more can be someone else's save.
    if (found && publishedAt(found, own) && (!wasPublished || found.version === own)) return found;
    notStored(found);
    throw error;
  }
}
