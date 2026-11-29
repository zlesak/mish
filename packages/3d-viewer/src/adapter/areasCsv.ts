/** One row of an area annotation CSV: colour of the area in its texture and its name. */
export interface AreaCsvRow {
  /** `#rrggbb`, lower case. */
  color: string;
  name: string;
}

const HEX6 = /^#[0-9a-f]{6}$/i;
const HEX3 = /^#[0-9a-f]{3}$/i;

/**
 * Areas of a texture from its CSV (FILE-010: `#colour;Name` per line, `;` separator, exactly two parts, trimmed, empty
 * lines skipped, `\n`, `\r\n` and `\r` line ends).
 *
 * For display only, and therefore lenient: the server validated the file at upload (FILE-010, `CSV_INVALID`), so a row
 * that still does not fit (or a colour that is not `#rgb`/`#rrggbb`) is skipped instead of breaking the viewer. Never
 * use it to decide anything security-relevant. It stays separate from the strict `parseAreasCsv` of `@mish/model-files`
 * on purpose (M2-4 round 2): that one is the gate (upload, `model-processing`, chapter check) and reports bad rows with
 * their numbers; this one only renders what the gate already let through, so the scene does not pull the upload rules
 * into its bundle and an older stored CSV never breaks the viewer.
 */
export function parseAreasCsv(csv: string | null | undefined): AreaCsvRow[] {
  if (!csv) return [];
  const rows: AreaCsvRow[] = [];
  for (const line of csv.split(/\r\n|\r|\n/)) {
    if (!line.trim()) continue;
    const parts = line.split(';');
    if (parts.length !== 2) continue;
    const color = parts[0]!.trim();
    const name = parts[1]!.trim();
    if (!name) continue;
    if (HEX6.test(color)) rows.push({ color: color.toLowerCase(), name });
    else if (HEX3.test(color)) {
      const [r, g, b] = color.slice(1).toLowerCase();
      rows.push({ color: `#${r}${r}${g}${g}${b}${b}`, name });
    }
  }
  return rows;
}
