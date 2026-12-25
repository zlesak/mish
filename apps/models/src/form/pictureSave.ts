// What a save does with the model's picture (#674): what goes with the write, what a refusal of it costs, and which
// picture the model holds afterwards. A picture never costs a save, and never makes one of nothing.
import { ApiError, failureOutcome, isApiError } from '@mish/api-client';
import type { Model, ModelPictureInput, ModelPictureView } from '@mish/api-client/models';
import { mainFileOf, type PictureShot } from './useModelPicture';

type Tree = NonNullable<Model['model']>;

/** A save refused for its picture alone: without it, it goes through. */
export const refusedPicture = (error: unknown, files: boolean) =>
  isApiError(error) &&
  ((error.errors ?? []).some((e) => e.pointer?.startsWith('/picture')) ||
    (!files && error.code === 'MODEL_PROCESSING'));

/** The picture was all there was to save and it did not get through: nothing is stored (SaveNotices). */
export const pictureNotSaved = ({ quota }: PictureShot) =>
  Object.assign(new ApiError({ type: 'about:blank', title: 'PICTURE_FAILED', status: 400, code: 'PICTURE_FAILED' }), {
    quota,
  });
export const isPictureNotSaved = (error: unknown) => isApiError(error) && error.code === 'PICTURE_FAILED';

export const taken = ({ pictureId, view }: ModelPictureInput) => ({ pictureId, pictureView: view });

/** The model `held` after its new files `next` took over: the server drops the picture and the view of other files. */
export function pictureAfterFiles(held: Model, over: Tree, next: Tree, sent: ModelPictureInput | undefined): Model {
  if (sent) return { ...held, ...taken(sent) };
  const other = next.id !== over.id;
  if (!other && mainFileOf(next) === mainFileOf(over)) return held;
  return { ...held, pictureId: null, pictureView: other ? null : (held.pictureView ?? null) };
}

const notSaved = () => new ApiError({ type: 'about:blank', title: 'NOT_SAVED', status: 400, code: 'NOT_SAVED' });

export interface PictureWrite<T> {
  shot: PictureShot;
  /** New files go with the save: the version check covers them. */
  files: boolean;
  version: number;
  /** The picture is all there is to save. */
  only: boolean;
  /** `from`: the files the picture was drawn from, when they are not the ones the form was opened with. */
  put: (picture: ModelPictureInput | undefined, from?: Tree) => Promise<T>;
  read: () => Promise<Model>;
  redraw: (found: Model, view: ModelPictureView | null) => Promise<PictureShot>;
  /** The uploaded picture cannot be used any more. */
  forget: () => void;
  /** The picture that goes with the save from now on. */
  onShot: (shot: PictureShot) => void;
}

/** The write of a stored model with its picture. */
export async function writeWithPicture<T>({
  shot,
  files,
  version,
  only,
  put,
  read,
  redraw,
  forget,
  onShot,
}: PictureWrite<T>): Promise<T> {
  let now = shot;
  const asked = shot.input;
  try {
    return await put(asked);
  } catch (error) {
    if (!asked) throw error;
    // The version check is also how the server says "not the files of this picture": the same version then.
    if (!files && isApiError(error) && error.code === 'VERSION_CONFLICT') {
      const found = await read().catch((failure: unknown) => {
        // Refused and not explained: not saved, which is not "changed by someone else".
        throw failureOutcome(failure) === null ? failure : notSaved();
      });
      if (found.version !== version) throw error;
      now = await redraw(found, asked.view);
      onShot(now);
      if (now.input) {
        try {
          return await put(now.input, found.model);
        } catch (again) {
          if (!isApiError(again) || (again.code !== 'VERSION_CONFLICT' && !refusedPicture(again, false))) throw again;
        }
      }
    } else if (!refusedPicture(error, files)) throw error;
    forget();
    const failed = { failed: true, quota: now.quota };
    onShot(failed);
    if (only) throw pictureNotSaved(failed);
    return put(undefined);
  }
}
