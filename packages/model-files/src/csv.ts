// Areas CSV (FILE-010): one area per line, `#colour;Name`, separator `;`, exactly two parts, outer spaces trimmed,
// empty lines skipped, line ends \n, \r\n and \r. Any other line is an error reported with its number, so the teacher
// fixes the file (CSV_INVALID params.lines). The colour must be `#rrggbb`: area links (@mish/content `AreaRef`) and
// the viewer's mask compare exactly that, lower case.

export interface Area {
  /** `#rrggbb`, lower case. */
  readonly color: string;
  readonly name: string;
}

export interface CsvLineError {
  /** 1-based line number. */
  readonly line: number;
  readonly code: 'CSV_ROW_FORMAT' | 'CSV_COLOR_FORMAT' | 'CSV_NAME_EMPTY';
}

export interface ParsedCsv {
  readonly areas: readonly Area[];
  readonly errors: readonly CsvLineError[];
}

const COLOR = /^#[0-9a-fA-F]{6}$/;

export function parseAreasCsv(text: string): ParsedCsv {
  const areas: Area[] = [];
  const errors: CsvLineError[] = [];
  const lines = (text.startsWith('\uFEFF') ? text.slice(1) : text).split(/\r\n|\r|\n/);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (line === '') return;
    const parts = line.split(';');
    if (parts.length !== 2) return void errors.push({ line: i + 1, code: 'CSV_ROW_FORMAT' });
    const color = parts[0]!.trim();
    const name = parts[1]!.trim();
    if (!COLOR.test(color)) return void errors.push({ line: i + 1, code: 'CSV_COLOR_FORMAT' });
    if (name === '') return void errors.push({ line: i + 1, code: 'CSV_NAME_EMPTY' });
    areas.push({ color: color.toLowerCase(), name });
  });
  return { areas, errors };
}

/** Colours, and names of a colour, one finding or refusal lists at most, so a wrong file does not flood the text. */
export const MAX_DUPLICATE_LISTED = 10;
/** A listed name is cut to this length: a name may be as long as the whole file. */
export const MAX_DUPLICATE_NAME_LENGTH = 80;

export interface DuplicateColor {
  /** `#rrggbb`, lower case. */
  readonly color: string;
  /** The areas of the colour as they are listed, in the order of the file; a last `…` = there are more. */
  readonly names: readonly string[];
}

export interface DuplicateColors {
  readonly colors: readonly DuplicateColor[];
  /** There are more colours than the listed ones. */
  readonly more: boolean;
}

/** At most MAX_DUPLICATE_NAME_LENGTH UTF-16 units and `…`; a surrogate pair is never cut in half. */
function shortName(name: string): string {
  if (name.length <= MAX_DUPLICATE_NAME_LENGTH) return name;
  const last = name.charCodeAt(MAX_DUPLICATE_NAME_LENGTH - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? MAX_DUPLICATE_NAME_LENGTH - 1 : MAX_DUPLICATE_NAME_LENGTH;
  return `${name.slice(0, end)}…`;
}

/**
 * Colours that several areas of one CSV (one texture) have. The viewer tells areas apart by colour only, so all but one
 * of them could never be reached. The same line written twice is one area.
 */
export function duplicateAreaColors(areas: readonly Area[]): DuplicateColors {
  const byColor = new Map<string, Map<string, string>>();
  for (const { color, name } of areas) {
    const names = byColor.get(color) ?? new Map<string, string>();
    byColor.set(color, names.set(name.normalize('NFC'), name));
  }
  const duplicated = [...byColor].filter(([, names]) => names.size > 1);
  return {
    colors: duplicated.slice(0, MAX_DUPLICATE_LISTED).map(([color, names]) => {
      const listed = [...names.values()].slice(0, MAX_DUPLICATE_LISTED).map(shortName);
      return { color, names: names.size > MAX_DUPLICATE_LISTED ? [...listed, '…'] : listed };
    }),
    more: duplicated.length > MAX_DUPLICATE_LISTED,
  };
}
