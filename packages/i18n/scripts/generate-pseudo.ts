// Writes locales/cs-XA/<ns>.json from locales/cs (pseudo-locale for tests, #109). Generated ahead of time so the
// browser does not need the ICU printer (ADR 0004 R12, size); check:i18n fails when these files are stale.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pseudoLanguage, renderPseudoCatalogs, sourceLanguage } from './catalog-check.ts';
import { defaultRepoRoot, localesDir, readCatalogs } from './files.ts';

const dir = localesDir(defaultRepoRoot, pseudoLanguage);
mkdirSync(dir, { recursive: true });
const pseudo = renderPseudoCatalogs(readCatalogs(defaultRepoRoot, sourceLanguage));
for (const file of readdirSync(dir)) {
  if (!pseudo.some((c) => `${c.namespace}.json` === file)) rmSync(path.join(dir, file));
}
for (const catalog of pseudo) {
  writeFileSync(path.join(dir, `${catalog.namespace}.json`), `${JSON.stringify(catalog.content, null, 2)}\n`);
}
console.log(`locales/${pseudoLanguage}: ${pseudo.map((c) => c.namespace).join(', ')}`);
