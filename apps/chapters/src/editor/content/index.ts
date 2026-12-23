// The one entry point of the rich-text editor (adapter.ts): the page loads it lazily, so Tiptap and its adapter are a
// chunk of their own that only the editor routes download (nfr.md `editor` row; the e2e network test asserts it is not
// on /chapters or /chapters/:id).
import { lazyRetry } from '@mish/ui/notification';
import type { ContentEditorComponent } from '../adapter';

export const ContentEditor = lazyRetry(async (): Promise<{ default: ContentEditorComponent }> => ({
  default: (await import('./TiptapEditor')).TiptapEditor,
}));
