// One place that builds the Tiptap editor of a chapter, used by the adapter and by the round-trip tests, so the tests
// run exactly the configuration teachers get.
import { Editor, type EditorOptions } from '@tiptap/core';
import type { ChapterContent } from '@mish/content';
import { toEditorHtml } from './convert';
import { chapterExtensions, type ChapterExtensionsOptions } from './extensions';

export interface ChapterEditorOptions extends ChapterExtensionsOptions {
  element: HTMLElement;
  content: ChapterContent;
  /** imageId → `blob:` URL of the stored images (R58); see toEditorHtml. */
  imageUrls?: ReadonlyMap<string, string>;
  label: string;
  onUpdate?: EditorOptions['onUpdate'];
  onTransaction?: EditorOptions['onTransaction'];
}

export function createChapterEditor(options: ChapterEditorOptions): Editor {
  return new Editor({
    element: options.element,
    // No runtime <style> (the strict CSP has no 'unsafe-inline'): the editor's styles are in our CSS module.
    injectCSS: false,
    extensions: chapterExtensions(options),
    content: toEditorHtml(options.content, options.imageUrls),
    // Spaces after a <br> and around inline marks are content (the Moodle import has them): ProseMirror would collapse
    // them while parsing, which is not a lossless round trip (SPIKE-editor.md).
    parseOptions: { preserveWhitespace: 'full' },
    editorProps: {
      attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': options.label, class: 'mish-editor' },
    },
    ...(options.onUpdate ? { onUpdate: options.onUpdate } : {}),
    ...(options.onTransaction ? { onTransaction: options.onTransaction } : {}),
  });
}
