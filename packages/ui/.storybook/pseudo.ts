// Pseudo-locale for stories (FE-06, #109): accented characters and ~40 % longer text show hard-coded strings, clipped
// labels and layouts that break with longer translations. @mish/i18n (W5/W8) brings the application version.
const map: Record<string, string> = {
  a: 'á',
  c: 'č',
  d: 'ď',
  e: 'ě',
  i: 'í',
  n: 'ň',
  o: 'ö',
  r: 'ř',
  s: 'š',
  t: 'ť',
  u: 'ů',
  y: 'ý',
  z: 'ž',
  A: 'Á',
  C: 'Č',
  D: 'Ď',
  E: 'Ě',
  I: 'Í',
  N: 'Ň',
  O: 'Ö',
  R: 'Ř',
  S: 'Š',
  T: 'Ť',
  U: 'Ů',
  Y: 'Ý',
  Z: 'Ž',
};

export function pseudo(text: string): string {
  const accented = [...text].map((ch) => map[ch] ?? ch).join('');
  const padding = '~'.repeat(Math.max(2, Math.round(text.length * 0.4)));
  return `[${accented} ${padding}]`;
}

/** Applies `pseudo` to every string in a props object (recursively; functions returning strings too). */
export function pseudoProps<T>(value: T): T {
  if (typeof value === 'string') return pseudo(value) as T;
  if (typeof value === 'function') {
    const fn = value as (...args: unknown[]) => unknown;
    return ((...args: unknown[]) => pseudoProps(fn(...args))) as T;
  }
  if (Array.isArray(value)) return value.map((v) => pseudoProps(v)) as T;
  if (value && typeof value === 'object' && !('$$typeof' in value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, k === 'href' || k === 'id' ? v : pseudoProps(v)]),
    ) as T;
  }
  return value;
}
