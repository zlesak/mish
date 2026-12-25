import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// A part's own class on an element that also has a class of layout/actions must win by specificity: the two sheets
// arrive in no fixed order once a part is lazy (#818: the landing page's outline link lost its border).
const src = path.join(__dirname, '../../src');

interface Rule {
  /** Classes, attributes and pseudo-classes in the upper digits, element names in the lowest one. */
  specificity: number;
  states: string[];
  subject: string[];
  declarations: [string, string][];
}

function rules(file: string): Rule[] {
  const css = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  // innermost blocks only, so the rules inside @media are read and the @media prelude is not
  return [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].flatMap(([, selectors = '', body = '']) =>
    selectors.split(',').map((selector) => {
      const compounds = selector.trim().split(/[\s>+~]+/);
      const subject = compounds[compounds.length - 1] ?? '';
      return {
        specificity:
          100 * (selector.match(/(?<!:):(?!:)[a-z-]+|\.[a-zA-Z][\w-]*|\[[^\]]*\]/g) ?? []).length +
          compounds.filter((compound) => /^[a-z]/.test(compound)).length,
        states: subject.match(/(?<!:):(?!:)[a-z-]+/g) ?? [],
        subject: [...subject.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1] ?? ''),
        declarations: body
          .split(';')
          .filter((d) => d.includes(':'))
          .map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()] as [string, string]),
      };
    }),
  );
}

/** A shorthand and its longhand write the same value: border and border-color, background and background-color. */
const overlap = (a: string, b: string) => a === b || a.startsWith(`${b}-`) || b.startsWith(`${a}-`);

function sources(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return sources(file);
    return file.endsWith('.tsx') ? [file] : [];
  });
}

const shared = rules(path.join(src, 'layout/actions.module.css'));

const elements = sources(src).flatMap((file) => {
  const code = fs.readFileSync(file, 'utf8');
  const sheet = /import styles from '(\.[^']+\.module\.css)'/.exec(code)?.[1];
  if (!sheet) return [];
  return [...code.matchAll(/className=\{`([^`]*)`\}/g)].flatMap(([, template = '']) => {
    const common = [...template.matchAll(/actions\.(\w+)/g)].map((m) => m[1] ?? '');
    const own = [...template.matchAll(/styles\.(\w+)/g)].map((m) => m[1] ?? '');
    return common.length && own.length ? [{ file, sheet: path.join(path.dirname(file), sheet), common, own }] : [];
  });
});

describe("a part's own class next to a class of layout/actions", () => {
  it('is found where it is used', () => {
    expect(elements.flatMap((element) => element.own)).toContain('outline');
  });

  it('wins by specificity, whatever the order of the two sheets', () => {
    const lost = elements.flatMap(({ file, sheet, common, own }) => {
      const mine = rules(sheet).filter((rule) => rule.subject.some((name) => own.includes(name)));
      return shared
        .filter((rule) => rule.subject.some((name) => common.includes(name)))
        .flatMap((theirs) =>
          theirs.declarations.flatMap(([property, value]) => {
            const set = mine.flatMap((rule) =>
              rule.declarations.filter(([p, v]) => overlap(p, property) && v !== value).map(() => rule),
            );
            const wins = set.some(
              (rule) =>
                rule.specificity > theirs.specificity && rule.states.every((state) => theirs.states.includes(state)),
            );
            return set.length && !wins
              ? [
                  `${path.relative(src, file)}: .${own.join('.')} ${property} against .${theirs.subject.join('.')}${theirs.states.join('')}`,
                ]
              : [];
          }),
        );
    });

    expect(lost).toEqual([]);
  });
});
