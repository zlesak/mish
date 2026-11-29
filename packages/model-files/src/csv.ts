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
