import { describe, expect, it } from 'vitest';
import { literalRegex, queryText } from '../../src/shared/query-text';

// The one regex escaper of the API (DEVCR-M2-9 MINOR-1): text from a query is matched literally, and no control
// character reaches a Mongo $regex raw (Mongo refuses a pattern with an embedded NUL → it used to be a 500).
describe('literalRegex', () => {
  it('matches the text literally: metacharacters lose their meaning (SRC-002)', () => {
    for (const text of ['C++ (základy)', '.*', '(a+)+$', '[', '\\', '{"$gt":""}', 'a|b', '^x$']) {
      const re = new RegExp(literalRegex(text));
      expect(re.test(`před ${text} za`), text).toBe(true);
      expect(re.test(text.replace(/[^\p{L}]/gu, 'Z') + 'Q'), text).toBe(text.replace(/[^\p{L}]/gu, 'Z') === text);
    }
  });

  it('writes control characters as \\xNN escapes, never raw (NUL included), and still matches them', () => {
    const pattern = literalRegex('a\u0000b\u0007c\u009f');
    expect(pattern).toBe('a\\x00b\\x07c\\x9f');
    expect(/\p{Cc}/u.test(pattern)).toBe(false);
    expect(new RegExp(pattern).test('xa\u0000b\u0007c\u009fy')).toBe(true);
  });
});

describe('queryText', () => {
  it('refuses NUL and other control characters with the format issue; whitespace controls are text', () => {
    const schema = queryText(10);
    for (const bad of ['\u0000', 'a\u0000b', '\u0007', '\u001b[0m', '\u007f', '\u0085x'])
      expect(schema.safeParse(bad).error?.issues[0]?.code, JSON.stringify(bad)).toBe('invalid_format');
    for (const good of ['', 'mozek', 'a\tb', 'a\nb\r', 'žluťoučký'])
      expect(schema.safeParse(good).success, JSON.stringify(good)).toBe(true);
    expect(schema.safeParse('x'.repeat(11)).success).toBe(false);
  });
});
