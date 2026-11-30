// Reads the inputs of check:i18n from a repository checkout (the real one, or a copy with a mutant in tests).
import { existsSync, globSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { languages, pseudoLanguage, type CatalogFile, type CheckInput } from './catalog-check.ts';
import { reservedKeys } from './reserved-keys.ts';

export const defaultRepoRoot = path.resolve(import.meta.dirname, '../../..');
export const packageDir = 'packages/i18n';
export const generatedProblemCodesPath = `${packageDir}/src/generated/problem-codes.ts`;

/** Code that may use texts: every app and package, without tests, stories and this package's scripts. */
export const sourceGlobs = ['apps/*/src/**/*.{ts,tsx}', 'packages/*/src/**/*.{ts,tsx}'];
export const notSource = /(\.(test|spec|stories)\.tsx?$)|(\.d\.ts$)|(\/src\/(test|generated)\/)/;

export const localesDir = (root: string, language: string) => path.join(root, packageDir, 'locales', language);

export function readCatalogs(root: string, language: string): CatalogFile[] {
  const dir = localesDir(root, language);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) => ({
      language,
      namespace: file.slice(0, -'.json'.length),
      content: JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as unknown,
    }));
}

export function readCheckInput(root: string = defaultRepoRoot): CheckInput {
  const catalogs = languages.flatMap((language) => readCatalogs(root, language));
  const sources = globSync(sourceGlobs, { cwd: root })
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => !notSource.test(file))
    .sort()
    .map((file) => ({ path: file, text: readFileSync(path.join(root, file), 'utf8') }));
  return {
    catalogs,
    sources,
    commonYaml: readFileSync(path.join(root, 'docs/api/common.yaml'), 'utf8'),
    generatedProblemCodes: readFileSync(path.join(root, generatedProblemCodesPath), 'utf8'),
    reservedKeys,
    pseudoCatalogs: readCatalogs(root, pseudoLanguage),
  };
}
