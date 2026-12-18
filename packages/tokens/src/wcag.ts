// WCAG 2.2 relative luminance and contrast ratio of opaque hex colours (FE-09, #39). scripts/contrast.mjs checks the
// token pairs with it; apps import it as `@mish/tokens/wcag` to check colours their components combine (#387).

/** Parses #rgb, #rrggbb or #rrggbbaa (alpha must be opaque: a translucent colour has no fixed contrast). */
export function parseHex(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(hex);
  if (!m?.[1]) throw new Error(`not a hex colour: ${hex}`);
  let digits = m[1];
  if (digits.length === 3) digits = [...digits].map((d) => d + d).join('');
  if (digits.length === 8 && digits.slice(6).toLowerCase() !== 'ff') throw new Error(`translucent colour: ${hex}`);
  const channel = (i: number) => parseInt(digits.slice(i, i + 2), 16);
  return [channel(0), channel(2), channel(4)];
}

/** WCAG relative luminance. */
export function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

/** WCAG contrast ratio, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}
