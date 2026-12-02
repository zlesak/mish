// A picture that arrives as a data URL (pasted HTML from a page or a program that carries its pictures along) is not
// kept in the document: it goes through the same shrink and upload as a chosen file, and the node then holds the id
// (CH-033, R58: no data URL is sent on save any more). While it uploads the node shows the data URL; the editor's
// `save()` waits for the uploads, and a picture that cannot be stored is taken out and reported.
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { dataUrlToBlob, describeFailure, ImageProblem, type ImageFailure, type UploadedImage } from './images';

export interface PastedImagesOptions {
  /** Shrinks and uploads a picture; resolves with the stored one and the `blob:` URL to show it by. */
  store: (blob: Blob) => Promise<{ image: UploadedImage; url: string }>;
  /** A picture could not be stored (it was removed from the document). */
  onFailed: (failure: ImageFailure) => void;
}

export interface PastedImagesStorage {
  /** Uploads started and not finished: `save()` waits for these. */
  pending: Set<Promise<void>>;
  /** Data URLs being uploaded (one upload per distinct picture). */
  inflight: Set<string>;
  /** Uploads run one after the other: a paste of ten pictures does not open ten requests. */
  queue: Promise<void>;
}

const key = new PluginKey('mishPastedImages');

export const PastedImages = Extension.create<PastedImagesOptions, PastedImagesStorage>({
  name: 'pastedImages',
  addOptions() {
    return {
      store: () => Promise.reject(new ImageProblem('unreadable')),
      onFailed: () => undefined,
    };
  },
  addStorage() {
    return { pending: new Set(), inflight: new Set(), queue: Promise.resolve() };
  },
  addProseMirrorPlugins() {
    const { options, storage, editor } = this;
    const nodesWith = (view: EditorView, src: string) => {
      const found: { pos: number; attrs: Record<string, unknown>; size: number }[] = [];
      view.state.doc.descendants((node, pos) => {
        if (node.type.name === 'image' && !node.attrs['imageId'] && node.attrs['src'] === src)
          found.push({ pos, attrs: node.attrs, size: node.nodeSize });
      });
      return found;
    };
    const finish = (src: string, result: { image: UploadedImage; url: string } | ImageFailure) => {
      if (editor.isDestroyed) return;
      const { view } = editor;
      const tr = view.state.tr.setMeta('addToHistory', false);
      // Back to front, so earlier positions stay valid while nodes are removed.
      for (const { pos, attrs, size } of nodesWith(view, src).reverse()) {
        if ('image' in result)
          tr.setNodeMarkup(pos, undefined, { ...attrs, imageId: result.image.imageId, src: result.url });
        else tr.delete(pos, pos + size);
      }
      if (tr.docChanged) view.dispatch(tr);
      if (!('image' in result)) options.onFailed(result);
    };
    const upload = (src: string) => async () => {
      try {
        const blob = dataUrlToBlob(src);
        if (!blob) throw new ImageProblem('type');
        finish(src, await options.store(blob));
      } catch (error) {
        finish(src, describeFailure(error));
      } finally {
        storage.inflight.delete(src);
      }
    };
    const scan = (view: EditorView) => {
      view.state.doc.descendants((node) => {
        const src = String(node.attrs['src'] ?? '');
        if (node.type.name !== 'image' || node.attrs['imageId'] || !src.startsWith('data:')) return;
        if (storage.inflight.has(src)) return;
        storage.inflight.add(src);
        const job = storage.queue.then(upload(src));
        storage.queue = job;
        storage.pending.add(job);
        void job.finally(() => storage.pending.delete(job));
      });
    };
    return [
      new Plugin({
        key,
        view: (view) => {
          // Not in the constructor's own task: the editor is not yet assigned to the view there.
          queueMicrotask(() => !editor.isDestroyed && scan(view));
          return { update: (updated, previous) => void (previous.doc !== updated.state.doc && scan(updated)) };
        },
      }),
    ];
  },
});

/** Waits for every picture still on its way to the server (the save must not run with a data URL in the document). */
export async function picturesStored(storage: PastedImagesStorage | undefined): Promise<void> {
  while (storage && storage.pending.size > 0) await Promise.allSettled([...storage.pending]);
}
