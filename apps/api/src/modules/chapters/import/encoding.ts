// The text of a page or of the manifest (#721): UTF-8 (what Moodle writes) or UTF-16 by its byte order mark; bytes
// that are neither are read by the encoding the file declares. A file that is UTF-8 but for a few bytes stays UTF-8
// and is reported, and so is one without a usable declaration.

/** A declaration stands at the start of a file (the HTML standard looks at 1024 bytes; editors write more before). */
const DECLARATION_BYTES = 4 * 1024;
const DECLARED = /<(?:meta\b[^<>]{0,512}?\bcharset|\?xml\b[^<>]{0,512}?\bencoding)\s*=\s*["']?\s*([a-z0-9_:.-]{1,40})/i;

export interface DecodedText {
  readonly text: string;
  /** False when some characters may be wrong. */
  readonly sure: boolean;
}

function decodeStrict(bytes: Uint8Array, label: string): string | null {
  try {
    return new TextDecoder(label, { fatal: true }).decode(bytes);
  } catch {
    // Not this encoding, or a label the runtime does not know.
    return null;
  }
}

/**
 * Whether the great majority (4 of 5) of the characters beyond ASCII are sound UTF-8: a text in a single-byte
 * encoding has next to none.
 */
function mostlyUtf8(lenient: string): boolean {
  let sound = 0;
  let bad = 0;
  for (const char of lenient) {
    if (char === '\uFFFD') bad++;
    else if (char > '\u007f') sound++;
  }
  return sound > 0 && sound >= 4 * bad;
}

export function decodeDocument(bytes: Uint8Array): DecodedText {
  const utf16 =
    bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
  const strict = decodeStrict(bytes, utf16 ?? 'utf-8');
  if (strict !== null) return { text: strict, sure: true };
  const lenient = new TextDecoder().decode(bytes);
  if (utf16 === null && !mostlyUtf8(lenient)) {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, DECLARATION_BYTES));
    const declared = DECLARED.exec(head)?.[1];
    // A file whose declaration can be read byte by byte is not UTF-16, whatever it says.
    if (declared !== undefined && !/^utf-?16/i.test(declared)) {
      const text = decodeStrict(bytes, declared);
      if (text !== null) return { text, sure: true };
    }
  }
  return { text: lenient, sure: false };
}
