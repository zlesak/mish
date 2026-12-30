// One place that builds the Tiptap editor of a chapter, used by the adapter and by the round-trip tests, so the tests
// run exactly the configuration teachers get.
import { Editor, type EditorOptions } from '@tiptap/core';
import type { ChapterContent } from '@mish/content';
import { bottomInset } from '@mish/ui/save-bar';
import { toEditorHtml } from './convert';
import { chapterExtensions, type ChapterExtensionsOptions } from './extensions';
import { cleanPastedHtml, isPictureOnlyHtml } from './paste';

export interface ChapterEditorOptions extends ChapterExtensionsOptions {
  element: HTMLElement;
  content: ChapterContent;
  /** imageId → `blob:` URL of the stored images (R58); see toEditorHtml. */
  imageUrls?: ReadonlyMap<string, string>;
  label: string;
  /** Pictures left out of pasted content (another site's address, a file on the teacher's disk): how many. */
  onImagesDropped?: (count: number) => void;
  /** Pictures (files) pasted or dropped without text: the page asks for their alt text and uploads them. */
  onImageFiles?: (files: File[]) => void;
  onUpdate?: EditorOptions['onUpdate'];
  onTransaction?: EditorOptions['onTransaction'];
}

/** ProseMirror's distances from the window's edges: `space`, and at the top and bottom what covers the page too. */
const belowEdge = (space: number) => ({
  get top() {
    // The page's scroll padding: the header where it stays, and the toolbar under it (editor.css).
    const covered = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
    return covered ? covered + CARET_GAP_PX : space;
  },
  left: space,
  right: space,
  get bottom() {
    const covered = bottomInset();
    return covered ? covered + CARET_GAP_PX : space;
  },
});

const CARET_GAP_PX = 8;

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
      // The caret is kept above the cookie strip and the save bar and below the header and the toolbar: ProseMirror
      // scrolls by itself and does not see the page's scroll padding (#660). Asked at each scroll, so it follows them.
      scrollThreshold: belowEdge(0),
      scrollMargin: belowEdge(5),
      // CH-034: Word, Google Docs and web content become the editor's own blocks and marks before they are read.
      transformPastedHTML: (html) => {
        const report = { droppedImages: 0 };
        const cleaned = cleanPastedHtml(html, report);
        if (report.droppedImages > 0) options.onImagesDropped?.(report.droppedImages);
        return cleaned;
      },
      // A screenshot or a dragged file is a picture, not text: it goes to the image dialog (alt text is required).
      // Word and Excel put a rendered picture on the clipboard next to their HTML: that paste is the HTML.
      handlePaste: (_view, event) => {
        const data = event.clipboardData;
        const files = [...(data?.files ?? [])].filter((f) => f.type.startsWith('image/'));
        if (!data || files.length === 0) return false;
        const html = data.getData('text/html');
        // "Copy image" in a browser: HTML with only the picture's address next to the file (#234). The plain text, if
        // any, is that address.
        const pictureOnly = html !== '' && isPictureOnlyHtml(html);
        if (!pictureOnly && (html !== '' || data.getData('text/plain') !== '')) return false;
        options.onImageFiles?.(files);
        return true;
      },
      handleDrop: (_view, event) => {
        const files = [...(event.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith('image/'));
        if (files.length === 0) return false;
        event.preventDefault();
        options.onImageFiles?.(files);
        return true;
      },
      attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': options.label, class: 'mish-editor' },
    },
    ...(options.onUpdate ? { onUpdate: options.onUpdate } : {}),
    ...(options.onTransaction ? { onTransaction: options.onTransaction } : {}),
  });
}
