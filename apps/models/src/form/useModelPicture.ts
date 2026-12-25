// The model's picture of the form (#674): whether one has to be drawn, what is drawn, and what a save takes of it. The
// drawing is PictureScene's (its own chunk, with the viewer). Nothing here ever fails a save.
import { useEffect, useRef, useState } from 'react';
import { isApiError } from '@mish/api-client';
import { uploadModelPicture, type Model, type ModelPictureInput, type ModelPictureView } from '@mish/api-client/models';
import type { PictureResult } from '@mish/3d-viewer';
import type { buildTree, FileEntry } from './files';

/** How long a save waits for the drawing and the upload of a picture before it goes without it. */
export const PICTURE_WAIT_MS = 5000;
/** A drawing that has not ended by then has failed: the files are large, or the drawing code did not arrive. */
export const PICTURE_DRAW_LIMIT_MS = 75_000;

/** A file to draw: one the browser has, or one of the stored model. */
export interface PictureFile {
  id: string;
  file?: Blob | undefined;
}
export interface PictureSource {
  modelId: string | undefined;
  version: number;
  model: PictureFile;
  main: PictureFile | null;
}
export interface PictureJob {
  key: string;
  source: PictureSource;
  view: ModelPictureView | null;
}
export interface MadePicture {
  key: string;
  blob: Blob;
  view: ModelPictureView | null;
}
/** What a save takes: the uploaded picture, or that one was to be made and there is none. */
export interface PictureShot {
  input?: ModelPictureInput;
  failed?: boolean;
  /** The upload was refused for the number of pictures not saved with a model yet. */
  quota?: boolean;
}

type Tree = NonNullable<Model['model']>;
export const mainFileOf = (tree: Tree) =>
  (tree.relatedFiles ?? []).find((file) => file.senseType === 'MAIN_TEXTURE')?.id ?? null;

/** The stored files of a model, as a picture is drawn from them. */
function storedSource(model: Model): PictureSource {
  const main = mainFileOf(model.model!);
  return {
    modelId: model.id,
    version: model.version ?? 0,
    model: { id: model.model!.id! },
    main: main === null ? null : { id: main },
  };
}

const sameView = (a: ModelPictureView | null, b: ModelPictureView | null) => JSON.stringify(a) === JSON.stringify(b);
const keyOf = (model: string, main: string | null, view: ModelPictureView | null) =>
  `${model}|${main}|${JSON.stringify(view)}`;

const canDraw = () =>
  typeof WebGL2RenderingContext !== 'undefined' &&
  (() => {
    const context = document.createElement('canvas').getContext('webgl2');
    context?.getExtension('WEBGL_lose_context')?.loseContext();
    return context !== null;
  })();

export function useModelPicture({
  model,
  built,
  entries,
  pending,
}: {
  model: Model | undefined;
  built: ReturnType<typeof buildTree>['tree'];
  entries: readonly FileEntry[];
  pending: number;
}) {
  const [webgl] = useState(canDraw);
  /** The teacher's view (`null`: back to the automatic one) and the model file it was chosen over. */
  const [choice, setChoice] = useState<{ view: ModelPictureView | null; model: string }>();
  /** "Vytvořit obrázek" of a model saved without one. */
  const [asked, setAsked] = useState(false);
  const [made, setMade] = useState<MadePicture>();
  const [failedKey, setFailedKey] = useState<string>();
  const [viewing, setViewing] = useState(false);
  /** A save draws from the files the server has by now. */
  const [redraw, setRedraw] = useState<PictureJob & { done: (made: MadePicture | null) => void }>();

  const stored = model?.model ? { model: model.model.id!, main: mainFileOf(model.model) } : null;
  const files =
    built && pending === 0
      ? {
          model: built.uploadId,
          main: built.relatedFiles?.find((node) => node.fileSenseType === 'MAIN_TEXTURE')?.uploadId ?? null,
        }
      : null;
  const newModelFile = !!files && !!stored && files.model !== stored.model;
  const newFiles = !!files && (!stored || newModelFile || files.main !== stored.main);
  const savedView = model?.pictureView ?? null;
  const chosen = choice && files && choice.model === files.model ? choice : null;
  const view = chosen ? chosen.view : !stored || newModelFile ? null : savedView;
  /** The server takes no picture for files it still processes. */
  const processing = model?.processingState === 'processing' && !newFiles;
  const viewChanged = !!chosen && !sameView(chosen.view, savedView);
  const creating = asked && !model?.pictureId;
  const needed = !!files && !processing && (newFiles || viewChanged || creating);
  const key = needed ? keyOf(files.model, files.main, view) : null;
  const ready = made && made.key === key ? made : null;
  const failed = key !== null && failedKey === key;
  /** An unsaved change of its own: new files are one already. */
  const dirty = webgl && needed && !newFiles && (viewChanged || !failed);

  const source = (): PictureSource | null => {
    if (!files) return null;
    const file = (id: string): PictureFile => {
      const entry = entries.find((e) => e.uploadId === id);
      return { id, file: entry && (!entry.stored || entry.stored.local) ? (entry.file as unknown as Blob) : undefined };
    };
    return {
      modelId: model?.id,
      version: model?.version ?? 0,
      model: file(files.model),
      main: files.main === null ? null : file(files.main),
    };
  };
  const job: PictureJob | null =
    redraw ?? (webgl && key !== null && !ready && !failed && !viewing ? { key, source: source()!, view } : null);

  const latestRef = useRef({ key, made, failedKey });
  const waitingRef = useRef(new Set<{ key: string; done: (made: MadePicture | null) => void }>());
  useEffect(() => {
    latestRef.current = { key, made, failedKey };
    for (const waiter of waitingRef.current) {
      const found = made?.key === waiter.key ? made : null;
      if (!found && failedKey !== waiter.key && key === waiter.key) continue;
      waitingRef.current.delete(waiter);
      waiter.done(found);
    }
  });

  const drawn = (of: PictureJob, result: PictureResult) => {
    const picture = 'error' in result ? null : { key: of.key, blob: result.picture, view: of.view };
    if (redraw && of.key === redraw.key) {
      setRedraw(undefined);
      // For the save that asked: the form's own picture stays.
      redraw.done(picture);
      return;
    }
    if (picture) setMade(picture);
    else setFailedKey(of.key);
  };

  const jobKey = job?.key;
  const drawnRef = useRef(drawn);
  const jobRef = useRef(job);
  useEffect(() => {
    drawnRef.current = drawn;
    jobRef.current = job;
  });
  useEffect(() => {
    if (jobKey === undefined) return;
    const timer = setTimeout(() => drawnRef.current(jobRef.current!, { error: 'aborted' }), PICTURE_DRAW_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [jobKey]);

  /** One upload of a drawn picture; its id is good for one save. */
  const uploadedRef = useRef(new WeakMap<Blob, string>());

  /** What is left of {@link PICTURE_WAIT_MS} for the save that runs: one limit, however often it draws. */
  const leftRef = useRef(PICTURE_WAIT_MS);

  /** What the picture to be drawn comes to within the save's limit, drawn and uploaded. */
  async function send(drawing: (signal: AbortSignal) => Promise<MadePicture | null>): Promise<PictureShot> {
    const controller = new AbortController();
    const { signal } = controller;
    const started = Date.now();
    const timer = setTimeout(() => controller.abort(new DOMException('late', 'TimeoutError')), leftRef.current);
    const late = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    const work = async (): Promise<PictureShot> => {
      const picture = await drawing(signal);
      if (!picture) return { failed: true };
      let pictureId = uploadedRef.current.get(picture.blob);
      if (pictureId === undefined) {
        ({ pictureId } = await uploadModelPicture({ file: picture.blob }, { signal }));
        uploadedRef.current.set(picture.blob, pictureId);
      }
      return { input: { pictureId, view: picture.view } };
    };
    try {
      return await Promise.race([work(), late]);
    } catch (error) {
      return { failed: true, quota: isApiError(error) && error.code === 'IMAGE_QUOTA_EXCEEDED' };
    } finally {
      clearTimeout(timer);
      leftRef.current = Math.max(0, leftRef.current - (Date.now() - started));
    }
  }

  return {
    webgl,
    dirty,
    needed: webgl && needed,
    /** What a save compares to tell that the teacher went on meanwhile. */
    choice,
    view,
    ready,
    failed,
    job,
    drawn,
    viewing,
    /** The source of the scene where the view is changed; `null`: there is nothing to draw. */
    viewSource: viewing ? source() : null,
    processing: !!model && processing,
    drawable: !!files,
    /** Why the automatic picture is back, or why there is another one with the same view. */
    note:
      (newModelFile && !chosen && savedView) || (choice && files && choice.model !== files.model && choice.view)
        ? ('newModel' as const)
        : view && stored && newFiles && !newModelFile
          ? ('newTexture' as const)
          : null,
    /** The stored picture still stands for what the form holds. */
    storedId: needed ? null : (model?.pictureId ?? null),
    viewChanged,
    openView: () => setViewing(true),
    closeView: () => setViewing(false),
    /** The view as the camera looked. */
    applyView(picture: Blob, own: ModelPictureView) {
      if (!files) return;
      setChoice({ view: own, model: files.model });
      setMade({ key: keyOf(files.model, files.main, own), blob: picture, view: own });
      setFailedKey(undefined);
      setViewing(false);
    },
    restore() {
      if (files) setChoice({ view: null, model: files.model });
      setFailedKey(undefined);
    },
    create() {
      setAsked(true);
      setFailedKey(undefined);
    },
    retry: () => setFailedKey(undefined),
    /** For a save that was just pressed. */
    forSave(): Promise<PictureShot> {
      setViewing(false);
      leftRef.current = PICTURE_WAIT_MS;
      const want = latestRef.current.key;
      if (!webgl || want === null) return Promise.resolve({});
      return send((signal) => {
        const { made: now, failedKey: none } = latestRef.current;
        if (now?.key === want) return Promise.resolve(now);
        if (none === want) return Promise.resolve(null);
        return new Promise((done) => {
          const waiter = { key: want, done };
          waitingRef.current.add(waiter);
          signal.addEventListener('abort', () => waitingRef.current.delete(waiter));
        });
      });
    },
    /** The server's files are not the ones the picture was drawn from: draws from those of `found`. */
    drawFrom(found: Model, own: ModelPictureView | null): Promise<PictureShot> {
      if (!webgl || !found.model) return Promise.resolve({ failed: true });
      return send(
        (signal) =>
          new Promise((done) => {
            const from = storedSource(found);
            const redrawKey = `redraw|${keyOf(from.model.id, from.main?.id ?? null, own)}`;
            setRedraw({ key: redrawKey, source: from, view: own, done });
            signal.addEventListener('abort', () => setRedraw(undefined));
          }),
      );
    },
    /** The upload of `shot` cannot be used any more. */
    forget() {
      uploadedRef.current = new WeakMap();
    },
  };
}

export type ModelPicture = ReturnType<typeof useModelPicture>;
