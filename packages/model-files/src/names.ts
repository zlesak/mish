// Safe file names (#44, T-B4-05): a name is metadata, never a path. The browser may send a full path (old IE, drag and
// drop of folders) or control characters; the stored name is the last path segment, NFC, without control and bidi
// characters, at most MAX_NAME_LENGTH characters with the extension kept.

export const MAX_NAME_LENGTH = 200;
const FALLBACK = 'file';

// C0/C1 controls, DEL, bidi overrides and isolates (U+202A–202E, U+2066–2069), zero-width and BOM.
// eslint-disable-next-line no-control-regex -- removing control characters is the point
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

export function safeFileName(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return FALLBACK;
  const segment = raw.split(/[/\\]/).pop() ?? '';
  let name = segment.normalize('NFC').replace(UNSAFE, '').trim();
  // A name of dots only ("..", ".") would read as a path component.
  if (/^\.*$/.test(name)) return FALLBACK;
  const chars = [...name];
  if (chars.length > MAX_NAME_LENGTH) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 10 ? [...name.slice(dot)] : [];
    name = chars.slice(0, MAX_NAME_LENGTH - ext.length).join('') + ext.join('');
  }
  return name;
}

/**
 * Base name without the extension, lower case, NFC (a Mac may write an accent apart from its letter): how FILE-012 pairs
 * `detail.csv` with `detail.jpg`.
 */
export function baseName(name: string): string {
  const dot = name.lastIndexOf('.');
  return (dot > 0 ? name.slice(0, dot) : name).normalize('NFC').toLowerCase();
}

/** Lower-case extension without the dot, '' when there is none. */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}
