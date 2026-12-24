import { useEffect, useState } from 'react';

/** The faces a guide is set in: its titles and its study text. */
const FACES = [
  '700 1em "Plus Jakarta Sans"',
  '400 1em "Source Serif 4"',
  '600 1em "Source Serif 4"',
  'italic 400 1em "Source Serif 4"',
];
/** A font that is later than this does not hold the guide back. */
export const FONTS_LIMIT_MS = 1000;

/**
 * Whether the fonts for `text` have arrived (`undefined`: the text is not there yet). A guide is long text in a narrow
 * column: drawn in the fallback font, its lines wrap anew when the font arrives and everything below moves (CLS).
 */
export function useFontsReady(text: string | undefined): boolean {
  const [readyFor, setReadyFor] = useState<string>();
  const supported = 'fonts' in document;

  useEffect(() => {
    if (!supported || text === undefined) return;
    let current = true;
    const ready = () => {
      if (current) setReadyFor(text);
    };
    const timer = setTimeout(ready, FONTS_LIMIT_MS);
    void Promise.all(FACES.map((face) => document.fonts.load(face, text))).then(ready, ready);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [supported, text]);

  return !supported || (text !== undefined && readyFor === text);
}
