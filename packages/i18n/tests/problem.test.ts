import { describe, expect, it } from 'vitest';
import { createI18n } from '../src/i18n';
import { failureMessage, problemCodes, problemMessage, problemValues } from '../src/problem';

describe('problem texts from the catalog (KD-02)', () => {
  it('every ProblemCode has a cs text, never the key', async () => {
    const instance = await createI18n({ language: 'cs' });
    for (const code of problemCodes) {
      const text = problemMessage(instance, { code, params: { chapters: [], quizzes: [] } });
      expect(text, code).not.toContain(code);
      expect(text.length, code).toBeGreaterThan(10);
    }
  });

  it('builds the text from code + params, plurals included', async () => {
    const instance = await createI18n({ language: 'cs' });
    const problem = { code: 'MODEL_IN_USE', params: { chapters: [{ id: 'a' }, { id: 'b' }], quizzes: [{ id: 'q' }] } };
    expect(problemMessage(instance, problem)).toBe('Model nelze smazat, protože ho používají 2 kapitoly a 1 kvíz.');
  });

  it.each([
    [1, 0, 'cs', 'Model nelze smazat, protože ho používá 1 kapitola.'],
    [0, 2, 'cs', 'Model nelze smazat, protože ho používají 2 kvízy.'],
    [5, 0, 'cs', 'Model nelze smazat, protože ho používá 5 kapitol.'],
    [2, 0, 'cs', 'Model nelze smazat, protože ho používají 2 kapitoly.'],
    [2, 0, 'en', 'The model cannot be deleted because 2 chapters use it.'],
    [0, 1, 'en', 'The model cannot be deleted because 1 quiz uses it.'],
  ] as const)('leaves out a zero count (%i chapters, %i quizzes, %s)', async (chapters, quizzes, language, text) => {
    const instance = await createI18n({ language });
    const params = { chapters: Array(chapters).fill({ id: 'a' }), quizzes: Array(quizzes).fill({ id: 'q' }) };
    expect(problemMessage(instance, { code: 'MODEL_IN_USE', params })).toBe(text);
  });

  it('never shows detail; an unknown code gets the INTERNAL_ERROR text', async () => {
    const instance = await createI18n({ language: 'cs' });
    const unknown = { code: 'FROM_THE_FUTURE', detail: 'stack trace for developers' } as const;
    const text = problemMessage(instance, unknown);
    expect(text).toBe(problemMessage(instance, { code: 'INTERNAL_ERROR' }));
    expect(text).not.toContain('stack trace');
  });

  // The gateway refuses over its rate limit without a problem body (INTERNAL_ERROR by status) or with a generic code.
  it.each(['INTERNAL_ERROR', 'REQUEST_INVALID'])('a 429 as %s says the server is busy', async (code) => {
    const instance = await createI18n({ language: 'cs' });
    expect(problemMessage(instance, { code, status: 429 })).toBe(
      'Server je teď vytížený. Zkuste to prosím za chvíli znovu.',
    );
  });

  it('TOO_MANY_ATTEMPTS keeps its own text with the wait', async () => {
    const instance = await createI18n({ language: 'cs' });
    const problem = { code: 'TOO_MANY_ATTEMPTS', status: 429, params: { retryAfterSeconds: 30 } };
    expect(problemMessage(instance, problem)).toBe('Příliš mnoho neúspěšných pokusů. Zkuste to znovu za 30 sekund.');
  });

  it('adds <name>Count for list params', () => {
    expect(problemValues({ roles: ['teacher'], currentVersion: 7 })).toEqual({
      roles: ['teacher'],
      rolesCount: 1,
      currentVersion: 7,
      hasParams: 'yes',
    });
    expect(problemValues()).toEqual({ hasParams: 'no' });
  });

  // A problem without params (nginx's 413 page turned into FILE_TOO_LARGE, a gateway, an older server) still gets a
  // complete sentence: no ICU placeholder may reach the user (DEVCR-M2-1 MINOR 2).
  it.each(['cs', 'en'] as const)('%s: every ProblemCode has a complete text without params', async (language) => {
    const instance = await createI18n({ language });
    for (const code of problemCodes) {
      const text = problemMessage(instance, { code });
      expect(text, code).not.toMatch(/[{}]/);
      expect(text.length, code).toBeGreaterThan(10);
    }
  });

  it('FILE_TOO_LARGE names the file and the limit when the server sends them', async () => {
    const instance = await createI18n({ language: 'cs' });
    expect(
      problemMessage(instance, { code: 'FILE_TOO_LARGE', params: { fileName: 'lebka.glb', maxMegabytes: 150 } }),
    ).toBe('Soubor lebka.glb je příliš velký. Nahrát lze soubor do 150 MB.');
    expect(problemMessage(instance, { code: 'FILE_TOO_LARGE' })).toBe(
      'Soubor je příliš velký. Nahrát lze soubor do 150 MB.',
    );
  });

  // M2-1 re-review NIT C: a problem with only some of the params a text uses must not show the raw ICU template.
  it.each(['cs', 'en'] as const)(
    '%s: partial params fall back to the generic sentence, never the template',
    async (language) => {
      const instance = await createI18n({ language });
      const partial = [
        { code: 'FILE_TOO_LARGE', params: { fileName: 'lebka.glb' } },
        { code: 'CSV_INVALID', params: { fileName: 'oblasti.csv' } },
        { code: 'MODEL_IN_USE', params: { chapters: [] } },
        { code: 'FILE_SCAN_PENDING', params: { other: 1 } },
      ];
      for (const problem of partial) {
        const text = problemMessage(instance, problem);
        expect(text, problem.code).not.toMatch(/[{}]/);
        expect(text, problem.code).toBe(problemMessage(instance, { code: problem.code }));
      }
    },
  );
});

describe('braces in a param value', () => {
  it('stay in the text, which keeps its file and names; a partial problem still gets the generic sentence', async () => {
    const instance = await createI18n({ language: 'cs' });
    const params = { fileName: 'oblasti{1}.csv', areas: '#ff0000 (Hlavice {caput}; }Krk{)' };
    const text = problemMessage(instance, { code: 'CSV_COLOR_DUPLICATE', params });
    expect(text).toContain('oblasti{1}.csv');
    expect(text).toContain(params.areas);
    const partial = { code: 'CSV_COLOR_DUPLICATE', params: { fileName: '{' } };
    expect(problemMessage(instance, partial)).toBe(problemMessage(instance, { code: partial.code }));
  });
});

describe('failureMessage (#716)', () => {
  it('a request without an answer is the connection; a problem keeps its own text, a bug the generic one', async () => {
    const instance = await createI18n({ language: 'cs' });
    const generic = problemMessage(instance, { code: 'INTERNAL_ERROR' });
    for (const lost of ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.'])
      // Marked where `fetch` throws (@mish/auth).
      expect(failureMessage(instance, Object.assign(new TypeError(lost), { network: true }))).toBe(
        'Nepodařilo se spojit se serverem. Zkontrolujte připojení a zkuste to znovu.',
      );
    // The same class from a bug of the code is no lost connection.
    expect(failureMessage(instance, new TypeError('x is undefined'))).toBe(generic);
    expect(failureMessage(instance, { code: 'VERSION_CONFLICT' })).toBe(
      problemMessage(instance, { code: 'VERSION_CONFLICT' }),
    );
    expect(failureMessage(instance, new Error('a bug'))).toBe(generic);
    expect(failureMessage(instance, undefined)).toBe(generic);
  });
});

it('a request that got no answer in time is not called a fault of the server', async () => {
  const i18n = await createI18n({ language: 'cs' });
  const unanswered = Object.assign(new Error('no answer in time'), { name: 'NoAnswerError' });
  expect(failureMessage(i18n, unanswered)).toBe(i18n.t('common:noAnswer'));
  expect(i18n.t('common:noAnswer')).not.toBe('noAnswer');
});
