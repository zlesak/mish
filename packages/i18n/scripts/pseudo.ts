import { parse, TYPE, type MessageFormatElement } from '@formatjs/icu-messageformat-parser';
import { printAST } from '@formatjs/icu-messageformat-parser/printer.js';

const accented: Readonly<Record<string, string>> = {
  a: 'á',
  c: 'č',
  d: 'ď',
  e: 'ě',
  i: 'í',
  n: 'ň',
  o: 'ó',
  r: 'ř',
  s: 'š',
  t: 'ť',
  u: 'ů',
  y: 'ý',
  z: 'ž',
  A: 'Á',
  C: 'Č',
  D: 'Ď',
  E: 'Ě',
  I: 'Í',
  N: 'Ň',
  O: 'Ó',
  R: 'Ř',
  S: 'Š',
  T: 'Ť',
  U: 'Ů',
  Y: 'Ý',
  Z: 'Ž',
};
const vowels = /[aeiouyáéěíóúůý]/i;

/** Literal text → accented and ~40 % longer (every other vowel doubled). Arguments and ICU syntax stay untouched. */
function stretch(text: string): string {
  let vowelIndex = 0;
  let out = '';
  for (const char of text) {
    const mapped = accented[char] ?? char;
    out += mapped;
    if (vowels.test(char) && vowelIndex++ % 2 === 0) out += mapped;
  }
  return out;
}

function transform(elements: MessageFormatElement[]): MessageFormatElement[] {
  return elements.map((el) => {
    if (el.type === TYPE.literal) return { ...el, value: stretch(el.value) };
    if (el.type === TYPE.plural || el.type === TYPE.select) {
      const options = Object.fromEntries(
        Object.entries(el.options).map(([key, option]) => [key, { ...option, value: transform(option.value) }]),
      );
      return { ...el, options };
    }
    return el;
  });
}

/** One ICU message → its pseudo-localized form, still a valid ICU message with the same arguments. */
export function pseudoLocalize(message: string): string {
  const ast = parse(message, { ignoreTag: true, requiresOtherClause: true });
  return `⟦${printAST(transform(ast))}⟧`;
}

/** Whole (nested) catalog → pseudo-localized copy. */
export function pseudoLocalizeCatalog(catalog: unknown): unknown {
  if (typeof catalog === 'string') return pseudoLocalize(catalog);
  if (catalog !== null && typeof catalog === 'object') {
    return Object.fromEntries(Object.entries(catalog).map(([key, value]) => [key, pseudoLocalizeCatalog(value)]));
  }
  return catalog;
}
