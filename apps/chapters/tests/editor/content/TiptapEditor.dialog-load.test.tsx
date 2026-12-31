// #527: the link dialog whose code does not arrive is a message the author can close; the text stays.
// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { I18nextProvider } from '@mish/i18n';
import { TiptapEditor } from '../../../src/editor/content/TiptapEditor';
import { loadI18n } from '../../render';

vi.mock('@mish/ui/notification', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mish/ui/notification')>();
  const failed = Object.assign(new Error('Loading chunk 3 failed.'), { name: 'ChunkLoadError' });
  return { ...actual, lazyRetry: () => actual.lazyRetry(() => Promise.reject(failed)) };
});

it('closes the message of a dialog that could not be loaded', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.elementFromPoint = () => null;
  const i18n = await loadI18n();
  const user = userEvent.setup();
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <TiptapEditor
          initial={{ blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Velký chocholík' } }] }}
          label="Obsah kapitoly"
          onChange={() => undefined}
          onAreaLinkRequest={() => undefined}
          onError={() => undefined}
          byPart={false}
          onByPartChange={() => undefined}
          onPartChange={() => undefined}
        />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await waitFor(() => expect(document.querySelector('[data-editor-ready="true"]')).not.toBeNull());
  act(() => {
    (
      document.querySelector('.ProseMirror') as HTMLElement & { editor: import('@tiptap/core').Editor }
    ).editor.commands.setTextSelection({ from: 1, to: 6 });
  });
  const link = screen.getByRole('button', { name: i18n.t('chapters:editor.toolbar.link') });
  const close = () => screen.queryByRole('button', { name: i18n.t('common:lazyFailed.close') });
  await user.click(link);
  await waitFor(() => expect(close()).not.toBeNull());
  await user.click(close()!);
  expect(close()).toBeNull();
  expect(screen.getByText('Velký chocholík')).toBeDefined();
  // It can be asked for again.
  await user.click(link);
  await waitFor(() => expect(close()).not.toBeNull());
});
