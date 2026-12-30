// @vitest-environment jsdom
// The two columns of a chapter's text and model (#613), the reader's and the student preview's: what a full screen of the
// scene does to their order.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { ReaderColumns, useSceneSize } from '../../src/reader/ReaderColumns';
import { loadI18n } from '../render';

let i18n: I18n;
let wide = true;
const listeners = new Set<() => void>();
const setWide = (next: boolean) =>
  act(() => {
    wide = next;
    listeners.forEach((listener) => listener());
  });

beforeAll(async () => {
  i18n = await loadI18n();
});
beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    get matches() {
      return query.includes('64rem') && wide;
    },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  })) as unknown as typeof window.matchMedia;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ getExtension: () => null } as never);
});
afterEach(() => {
  cleanup();
  listeners.clear();
  vi.restoreAllMocks();
  delete (window as { matchMedia?: unknown }).matchMedia;
});

function Page({ full }: { full: boolean }) {
  const size = useSceneSize('s1');
  return (
    <I18nextProvider i18n={i18n}>
      <ReaderColumns
        title="Femur"
        titleId="title"
        size={size}
        text={() => <p>chapter text</p>}
        scene={
          <div data-fullscreen={full ? 'fallback' : undefined}>
            <button>full screen</button>
          </div>
        }
      />
    </I18nextProvider>
  );
}

describe('the columns of a chapter in full screen', () => {
  it.each([
    ['narrower', true],
    ['wider', false],
  ])('stay while it lasts and change after it: %s', async (_, from) => {
    wide = from;
    const page = render(<Page full />);
    const textFirst = () =>
      !!(
        screen.getByText('chapter text').compareDocumentPosition(screen.getByRole('region')) &
        Node.DOCUMENT_POSITION_FOLLOWING
      );
    screen.getByRole('button', { name: 'full screen' }).focus();
    setWide(!from);
    expect(textFirst()).toBe(from);
    await act(async () => page.rerender(<Page full={false} />));
    await waitFor(() => expect(textFirst()).toBe(!from));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'full screen' }));
  });
});
