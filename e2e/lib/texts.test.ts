// zlesak/mish#409 (DEVCR B1): every catalog text the suite names (`<namespace>:<dotted.key>`, in specs, steps and
// features) resolves through `catalogText`. A key moved or removed in @mish/i18n, or a namespace missing from `texts`,
// fails here in the unit run instead of in a browser run against a stack.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { remoteNames } from '@mish/mf-config';
import { catalogText, formatText, startTitle } from './texts';

const root = path.resolve(import.meta.dirname, '..');
/** Every namespace of the cs catalogs, also those `texts` does not load (that is the mistake to catch). */
const namespaces = readdirSync(path.resolve(root, '../packages/i18n/locales/cs'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.slice(0, -'.json'.length));
const skipped = new Set(['node_modules', '.features-gen', 'playwright-report', 'test-results', 'blob-report']);
const sources = (readdirSync(root, { recursive: true }) as string[])
  .filter((f) => !f.split(path.sep).some((part) => skipped.has(part)))
  .filter((f) => /\.(ts|feature)$/.test(f) && !f.endsWith('.test.ts'));

/** Escapes every regular-expression metacharacter, so a namespace is matched literally. */
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');

/** A whole quoted literal that names a catalog text: 'ns:a.b', "ns:a.b" or `ns:a.b` (no interpolation). */
const reference = new RegExp(
  String.raw`(['"\`])((?:${namespaces.map(escapeRegExp).join('|')}):[A-Za-z][\w]*(?:\.[\w]+)+)\1`,
  'g',
);

/** Each text reference with the files that name it. */
function textReferences(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const file of sources)
    for (const match of readFileSync(path.join(root, file), 'utf8').matchAll(reference))
      found.set(match[2]!, [...(found.get(match[2]!) ?? []), file]);
  return found;
}

describe('catalog texts named by the e2e suite', () => {
  const references = textReferences();

  it('are found in specs, steps and features (the scan works)', () => {
    expect(references.size).toBeGreaterThan(100);
    expect(sources.some((f) => f.endsWith('.feature'))).toBe(true);
    expect([...references.values()].flat().some((f) => f.startsWith(`steps${path.sep}`))).toBe(true);
    expect([...references.values()].flat().some((f) => f.startsWith(`specs${path.sep}`))).toBe(true);
  });

  it('each resolves to a cs text through catalogText', () => {
    const missing = [...references]
      .filter(([ref]) => {
        try {
          catalogText(ref);
          return false;
        } catch {
          return true;
        }
      })
      .map(([ref, files]) => `${ref} (${[...new Set(files)].join(', ')})`);
    expect(missing).toEqual([]);
  });
});

// #381: the start page of every remote is its listing; its h1 is the remote's `page.title`, except the remote courses,
// whose `page.*` texts are the course page and whose listing is `list.title` (catalog keys kept, PV-4).
describe('the h1 of every remote start page (budgets, release stack)', () => {
  it('is a cs text of the remote, the listing title of courses', () => {
    for (const name of remoteNames) expect(startTitle(name), name).toBeTruthy();
    expect(startTitle('courses')).toBe(catalogText('courses:list.title'));
    expect(startTitle('chapters')).toBe(catalogText('chapters:page.title'));
  });
});

describe('a message with values', () => {
  it('takes the plural branch of the count', () => {
    const score = catalogText('quiz-results:results.meta.scoreValue');
    expect(formatText(score, { score: 1, max: 1 })).toBe('1 / 1 bodu');
    expect(formatText(score, { score: 1, max: 5 })).toBe('1 / 5 bodů');
  });

  it('fails rather than leaving a placeholder', () => {
    expect(() => formatText('{a} a {b}', { a: 1 })).toThrow('{b}');
  });
});
