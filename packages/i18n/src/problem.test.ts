import { describe, expect, it } from 'vitest';
import { createI18n } from './i18n';
import { problemCodes, problemMessage, problemValues } from './problem';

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
    expect(problemMessage(instance, problem)).toBe('Model nelze smazat, protože ho používá 2 kapitoly a 1 kvíz.');
  });

  it('never shows detail; an unknown code gets the INTERNAL_ERROR text', async () => {
    const instance = await createI18n({ language: 'cs' });
    const unknown = { code: 'FROM_THE_FUTURE', detail: 'stack trace for developers' } as const;
    const text = problemMessage(instance, unknown);
    expect(text).toBe(problemMessage(instance, { code: 'INTERNAL_ERROR' }));
    expect(text).not.toContain('stack trace');
  });

  it('adds <name>Count for list params', () => {
    expect(problemValues({ roles: ['teacher'], currentVersion: 7 })).toEqual({
      roles: ['teacher'],
      rolesCount: 1,
      currentVersion: 7,
    });
  });
});
