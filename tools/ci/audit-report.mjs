// @ts-check
// Turns `pnpm audit --json` into the nightly report (.github/workflows/audit-nightly.yml).
// Usage: node tools/ci/audit-report.mjs <audit.json> <body.md>
// Prints the number of high/critical advisories; writes a Markdown issue body to <body.md> when there are any.
// Exits 2 when the input is not an audit report (registry down, pnpm error), so the job fails instead of passing quietly.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** @typedef {{ module_name: string, severity: string, title: string, url: string, vulnerable_versions: string, patched_versions: string, findings?: { version: string, paths?: string[] }[] }} Advisory */

/**
 * @param {unknown} report parsed `pnpm audit --json`
 * @returns {{ count: number, body: string }}
 */
export function summarize(report) {
  if (!report || typeof report !== 'object' || !('advisories' in report) || !('metadata' in report)) {
    throw new Error('not a pnpm audit report');
  }
  const advisories = /** @type {Advisory[]} */ (
    Object.values(/** @type {{ advisories: object }} */ (report).advisories)
  );
  const relevant = advisories
    .filter((a) => a.severity === 'high' || a.severity === 'critical')
    .sort((a, b) => a.module_name.localeCompare(b.module_name));
  if (relevant.length === 0) return { count: 0, body: '' };
  const rows = relevant.map((a) => {
    const installed = [...new Set((a.findings ?? []).map((f) => f.version))].join(', ');
    return `| ${a.severity} | \`${a.module_name}\` ${installed} | ${a.patched_versions} | [${a.title}](${a.url}) |`;
  });
  const body = [
    'Noční `pnpm audit --audit-level high` na `main` našel zranitelnosti v závislostech.',
    'Issue se aktualizuje při každém nočním běhu a zavře se, až audit projde.',
    '',
    '| Závažnost | Balíček (nainstalovaná verze) | Opraveno v | Advisory |',
    '|---|---|---|---|',
    ...rows,
  ].join('\n');
  return { count: relevant.length, body };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) {
    console.error('usage: audit-report.mjs <audit.json> <body.md>');
    process.exit(2);
  }
  try {
    const { count, body } = summarize(JSON.parse(readFileSync(input, 'utf8')));
    if (count > 0) writeFileSync(output, body);
    console.log(count);
  } catch (error) {
    console.error('audit-report:', error instanceof Error ? error.message : error);
    process.exit(2);
  }
}
