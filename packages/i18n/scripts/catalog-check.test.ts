// Mutants for check:i18n (#109): each check must fail on a deliberately broken catalog or source file. The CLI tests
// run the real script against a copy of the repository files with one mutant, as CI would see it.
import { execFileSync } from 'node:child_process';
import { cpSync, globSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  checkCatalog,
  flattenCatalog,
  integerPluralCategories,
  renderProblemCodesModule,
  renderPseudoCatalogs,
  type CheckInput,
} from './catalog-check.ts';
import { defaultRepoRoot, notSource, readCheckInput, sourceGlobs } from './files.ts';

const real = readCheckInput();

/** The real input with one change. */
function mutant(change: (input: CheckInput) => void): string[] {
  const input = structuredClone(real) as CheckInput;
  change(input);
  return checkCatalog(input);
}

const catalog = (input: CheckInput, language: string, namespace: string) => {
  const found = input.catalogs.find((c) => c.language === language && c.namespace === namespace);
  if (!found) throw new Error(`no ${language}/${namespace}`);
  return found.content as Record<string, unknown>;
};

const source = (text: string) => (input: CheckInput) => {
  input.sources.push({ path: 'apps/mutant/src/Page.tsx', text });
};

// Scans every source file of the repository, which grows with each slice and shares the CI runner's CPU with
// the other turbo tasks, so it gets the same generous timeout as the CLI tests below.
describe('check:i18n on the repository', { timeout: 60_000 }, () => {
  it('passes', () => {
    expect(checkCatalog(real)).toEqual([]);
  });
});

describe('pseudo-locale catalogs (locales/cs-XA)', { timeout: 60_000 }, () => {
  it('have exactly the namespaces and keys of cs, every text bracketed', () => {
    const keysOf = (language: string) =>
      Object.fromEntries(
        (language === 'cs-XA' ? real.pseudoCatalogs : real.catalogs.filter((c) => c.language === language)).map((c) => [
          c.namespace,
          [...flattenCatalog(c.content, c.namespace, []).keys()].sort(),
        ]),
      );
    expect(keysOf('cs-XA')).toEqual(keysOf('cs'));
    for (const c of real.pseudoCatalogs) {
      for (const text of flattenCatalog(c.content, c.namespace, []).values()) expect(text).toMatch(/^⟦.*⟧$/s);
    }
  });

  it('a cs text changed without regenerating', () => {
    expect(mutant((i) => (catalog(i, 'cs', 'shell').app = { name: 'MISH 2' }))).toEqual([
      expect.stringMatching(/locales\/cs-XA\/shell\.json is stale; run `pnpm --filter @mish\/i18n generate:pseudo`/),
    ]);
  });

  it('a missing or orphaned pseudo namespace', () => {
    const errors = mutant((i) => {
      i.pseudoCatalogs = i.pseudoCatalogs.filter((c) => c.namespace !== 'models');
      i.pseudoCatalogs.push({ language: 'cs-XA', namespace: 'gone', content: {} });
    });
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/locales\/cs-XA\/models\.json is missing/),
        expect.stringMatching(/locales\/cs-XA\/gone\.json has no cs source/),
      ]),
    );
  });
});

// Each mutant runs the whole check:i18n CLI over a catalogue copy: seconds on a slow CI runner, so the same
// generous timeout as the repository run above.
describe('check:i18n mutants', { timeout: 60_000 }, () => {
  it('a ProblemCode without cs text', () => {
    expect(mutant((i) => delete catalog(i, 'cs', 'errors').MODEL_IN_USE)).toContain(
      'cs: ProblemCode MODEL_IN_USE has no text in locales/cs/errors.json',
    );
  });

  it('an error text for a code that is not in the contract', () => {
    expect(mutant((i) => (catalog(i, 'cs', 'errors').OLD_CODE = 'Stará chyba.'))).toEqual(
      expect.arrayContaining(['cs: "errors:OLD_CODE" is not a ProblemCode in docs/api/common.yaml']),
    );
  });

  it('a new ProblemCode in the contract (generated list stale, text missing)', () => {
    const errors = mutant((i) => {
      i.commonYaml = i.commonYaml.replace(
        '        - INTERNAL_ERROR',
        '        - INTERNAL_ERROR\n        - QUOTA_EXCEEDED',
      );
    });
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/problem-codes\.ts is stale/),
        'cs: ProblemCode QUOTA_EXCEEDED has no text in locales/cs/errors.json',
      ]),
    );
  });

  it('a hand-edited generated list', () => {
    expect(mutant((i) => (i.generatedProblemCodes = renderProblemCodesModule(['NOT_FOUND'])))).toEqual([
      expect.stringMatching(/problem-codes\.ts is stale/),
    ]);
  });

  it('invalid ICU syntax', () => {
    expect(mutant((i) => (catalog(i, 'cs', 'common').points = '{count, plural, one {# bod} few {# body}'))).toEqual(
      expect.arrayContaining([expect.stringMatching(/locales\/cs\/common\.json: "points": invalid ICU syntax/)]),
    );
  });

  it('a plural without `other`', () => {
    expect(mutant((i) => (catalog(i, 'cs', 'common').points = '{count, plural, one {# bod} few {# body}}'))).toEqual(
      expect.arrayContaining([expect.stringMatching(/"points": invalid ICU syntax/)]),
    );
  });

  it('integer plural categories per language: cs one/few/other (many only for decimals), en one/other', () => {
    expect(integerPluralCategories('cs').sort()).toEqual(['few', 'one', 'other']);
    expect(integerPluralCategories('en').sort()).toEqual(['one', 'other']);
  });

  it('a Czech plural without few (I18N-004: would print "2 bodů")', () => {
    expect(mutant((i) => (catalog(i, 'cs', 'common').points = '{count, plural, one {# bod} other {# bodů}}'))).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/locales\/cs\/common\.json: "points": plural \{count\} lacks "few" required in cs/),
      ]),
    );
  });

  it('a nested plural without one, inside a select', () => {
    expect(
      mutant(
        (i) =>
          (catalog(i, 'cs', 'common').points =
            '{kind, select, quiz {{count, plural, few {# body} other {# bodů}}} other {{count, plural, one {# bod} few {# body} other {# bodů}}}}'),
      ),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/plural \{count\} lacks "one" required in cs/)]));
  });

  it('an English plural without one', () => {
    expect(mutant((i) => (catalog(i, 'en', 'common').points = '{count, plural, other {# points}}'))).toEqual([
      expect.stringMatching(/locales\/en\/common\.json: "points": plural \{count\} lacks "one" required in en/),
    ]);
  });

  it('a plural category the language does not have (few in en)', () => {
    expect(
      mutant(
        (i) => (catalog(i, 'en', 'common').points = '{count, plural, one {# point} few {# points} other {# points}}'),
      ),
    ).toEqual([expect.stringMatching(/plural category "few" of \{count\} does not exist in en/)]);
  });

  it('a key missing in en', () => {
    expect(mutant((i) => delete (catalog(i, 'en', 'shell').nav as Record<string, unknown>).models)).toEqual([
      'en: "shell:nav.models" is missing (exists in cs)',
    ]);
  });

  it('a key only in en', () => {
    expect(mutant((i) => (catalog(i, 'en', 'common').extra = 'Extra'))).toEqual([
      'en: "common:extra" does not exist in cs',
    ]);
  });

  it('a whole namespace missing in en', () => {
    expect(
      mutant((i) => (i.catalogs = i.catalogs.filter((c) => !(c.language === 'en' && c.namespace === 'models')))),
    ).toEqual(expect.arrayContaining(['locales/en/models.json is missing']));
  });

  it('en uses other arguments than cs', () => {
    expect(mutant((i) => (catalog(i, 'en', 'common').points = '{n, plural, one {# point} other {# points}}'))).toEqual([
      expect.stringMatching(/en: "common:points" uses arguments \{n\}, cs uses \{count\}/),
    ]);
  });

  it('a non-string value', () => {
    expect(mutant((i) => (catalog(i, 'cs', 'common').count = 3))).toEqual(
      expect.arrayContaining([expect.stringMatching(/"count" must be a string/)]),
    );
  });

  it('a key used in code without a cs text', () => {
    const errors = mutant(source("const { t } = useTranslation('models');\nt('page.subtitle');"));
    expect(errors).toEqual(['apps/mutant/src/Page.tsx:2: "models:page.subtitle" has no cs text']);
  });

  it('explicit ns:key, ns option and <Trans i18nKey> are recognised', () => {
    const errors = mutant(
      source(
        [
          "i18n.t('shell:nav.missing');",
          "t('remote.gone', { ns: 'shell' });",
          '<Trans i18nKey="models:page.nothing" />;',
          "t('nowhere');",
        ].join('\n'),
      ),
    );
    expect(errors).toEqual([
      'apps/mutant/src/Page.tsx:1: "shell:nav.missing" has no cs text',
      'apps/mutant/src/Page.tsx:2: "shell:remote.gone" has no cs text',
      'apps/mutant/src/Page.tsx:3: "models:page.nothing" has no cs text',
      'apps/mutant/src/Page.tsx:4: "common:nowhere" has no cs text',
    ]);
  });

  it('a computed key', () => {
    expect(mutant(source('const key = `page.${name}`;\nt(key);'))).toEqual([
      'apps/mutant/src/Page.tsx:2: t() needs a literal key (or problemKey(code)); computed keys cannot be checked',
    ]);
  });

  it('an unprefixed key in a file with two namespaces', () => {
    expect(mutant(source("useTranslation('models');\ngetFixedT(null, 'shell');\nt('page.title');"))).toEqual([
      expect.stringMatching(/:3: "page.title" is ambiguous/),
    ]);
  });

  it('an unused key', () => {
    expect(
      mutant((i) => {
        catalog(i, 'cs', 'common').unusedKey = 'Nikde';
        catalog(i, 'en', 'common').unusedKey = 'Nowhere';
        i.pseudoCatalogs = renderPseudoCatalogs(i.catalogs);
      }),
    ).toEqual(['cs: "common:unusedKey" is not used in code (delete it or add it to reservedKeys with a reason)']);
  });

  it('a reserved key that code now uses', () => {
    expect(mutant(source("t('common:points', { count: 1 });"))).toEqual([
      'apps/mutant/src/Page.tsx:1: "common:points" is used now; remove it from reservedKeys',
    ]);
  });

  it('used keys are not reported as unused once the reservation is gone', () => {
    expect(
      mutant((i) => {
        const { 'common:points': _, ...others } = i.reservedKeys;
        i.reservedKeys = { ...others, 'shell:*': 'x', 'models:*': 'x' };
        source("t('common:points', { count: 1 });")(i);
      }),
    ).toEqual([]);
  });
});

// The CLI runs in a real Node process (~1 s locally, several seconds on a CI runner shared with the other turbo tasks).
// The tree it reads is copied once, and only the files the check reads (not tests, stories, assets or build output):
// copying and deleting the whole of `apps` for every test took >20 s under load and its cleanup hit the 10 s hook
// timeout, which `timeout` below does not cover. A test only changes the locales, so they alone are restored after it.
describe('check:i18n CLI (node scripts/check-i18n.ts)', { timeout: 60_000 }, () => {
  const script = path.join(import.meta.dirname, 'check-i18n.ts');
  const localesPath = 'packages/i18n/locales';
  let root: string;

  const copyFile = (file: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    cpSync(path.join(defaultRepoRoot, file), path.join(root, file));
  };
  const restoreLocales = () =>
    cpSync(path.join(defaultRepoRoot, localesPath), path.join(root, localesPath), { recursive: true });

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), 'mish-i18n-'));
    // The sources the check scans (texts of a shared package such as @mish/3d-viewer are used only there).
    const sources = globSync(sourceGlobs, { cwd: defaultRepoRoot })
      .map((file) => file.split(path.sep).join('/'))
      .filter((file) => !notSource.test(file));
    for (const file of ['docs/api/common.yaml', 'packages/i18n/src/generated/problem-codes.ts', ...sources]) {
      copyFile(file);
    }
    restoreLocales();
  });

  afterEach(restoreLocales);

  // execFileSync reaps the CLI child before each test ends, so nothing is running when the tree is removed.
  afterAll(() => rm(root, { recursive: true, force: true }));

  /** Applies the mutant to the copy and runs the CLI on it. */
  function runOnCopy(mutate: (root: string) => void): { status: number; output: string } {
    mutate(root);
    try {
      return {
        status: 0,
        output: execFileSync(process.execPath, [script, '--root', root], { encoding: 'utf8', stdio: 'pipe' }),
      };
    } catch (error) {
      const failed = error as { status: number; stderr: string };
      return { status: failed.status, output: failed.stderr };
    }
  }

  const editJson = (file: string, edit: (json: Record<string, unknown>) => void) => {
    const json = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    edit(json);
    writeFileSync(file, JSON.stringify(json, null, 2));
  };

  it('passes on an unchanged copy', () => {
    expect(runOnCopy(() => undefined)).toMatchObject({ status: 0, output: expect.stringMatching(/check:i18n ok/) });
  });

  it('fails when a ProblemCode text is deleted', () => {
    const result = runOnCopy((root) =>
      editJson(path.join(root, 'packages/i18n/locales/cs/errors.json'), (json) => delete json.NOT_FOUND),
    );
    expect(result.status).toBe(1);
    expect(result.output).toContain('ProblemCode NOT_FOUND has no text in locales/cs/errors.json');
  });

  it('fails on invalid ICU', () => {
    const result = runOnCopy((root) =>
      editJson(path.join(root, 'packages/i18n/locales/cs/common.json'), (json) => {
        json.points = '{count, plural, one {# bod} few {# body} other {# bodů}';
      }),
    );
    expect(result.status).toBe(1);
    expect(result.output).toMatch(/"points": invalid ICU syntax/);
  });
});
