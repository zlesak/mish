// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FONTS_LIMIT_MS, useFontsReady } from '../../src/docs/useFontsReady';

/** jsdom has no `document.fonts`: a fake that answers when told to. */
function fakeFonts() {
  const asked: [string, string | undefined][] = [];
  const waiting: (() => void)[] = [];
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: {
      load: (font: string, text?: string) => {
        asked.push([font, text]);
        return new Promise<void>((resolve) => waiting.push(resolve));
      },
    },
  });
  return { asked, arrive: () => act(async () => waiting.splice(0).forEach((resolve) => resolve())) };
}

afterEach(() => {
  delete (document as { fonts?: unknown }).fonts;
  vi.useRealTimers();
});

describe('a guide waits for its fonts, so its lines do not wrap anew under the reader (#666)', () => {
  it('is ready at once where fonts cannot be asked for', () => {
    expect(renderHook(() => useFontsReady('Návod')).result.current).toBe(true);
  });

  it('asks for the faces of the guide with its text and is ready when they have arrived', async () => {
    const fonts = fakeFonts();
    const hook = renderHook(({ text }) => useFontsReady(text), {
      initialProps: { text: undefined as string | undefined },
    });
    expect(fonts.asked).toEqual([]);
    expect(hook.result.current).toBe(false);
    hook.rerender({ text: 'Řezy' });
    expect(fonts.asked.every(([, text]) => text === 'Řezy')).toBe(true);
    expect(fonts.asked.map(([font]) => font)).toEqual(
      expect.arrayContaining([expect.stringContaining('Source Serif 4'), expect.stringContaining('Plus Jakarta Sans')]),
    );
    expect(hook.result.current).toBe(false);
    await fonts.arrive();
    expect(hook.result.current).toBe(true);
  });

  it('does not hold the guide back for a font that does not come', async () => {
    vi.useFakeTimers();
    fakeFonts();
    const hook = renderHook(() => useFontsReady('Návod'));
    await act(() => vi.advanceTimersByTimeAsync(FONTS_LIMIT_MS));
    expect(hook.result.current).toBe(true);
  });
});
