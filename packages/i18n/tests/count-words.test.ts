import { describe, expect, it } from 'vitest';
import { createI18n } from '../src/i18n';

/** The words around a number agree with it, and a person signs in under a "přihlašovací jméno". */
describe('words around numbers', () => {
  it.each([
    [
      'cs',
      [
        '0 / 1 bodu · 0 %',
        '2 / 3 bodů · 0 %',
        '1 člen',
        '5 členů',
        'Bez chyb · publikovat jde',
        'přihlašovací jméno jana',
      ],
    ],
    [
      'en',
      [
        '0 / 1 point · 0 %',
        '2 / 3 points · 0 %',
        '1 member',
        '5 members',
        'No errors · can be published',
        'username jana',
      ],
    ],
  ] as const)('%s', async (language, expected) => {
    const i18n = await createI18n({ language });
    await i18n.loadNamespaces(['quizzes', 'groups', 'quiz-editor']);
    const texts = [
      i18n.t('quizzes:detail.last.score', { score: 0, max: 1, percent: '0 %' }),
      i18n.t('quizzes:detail.last.score', { score: 2, max: 3, percent: '0 %' }),
      i18n.t('groups:list.meta.members', { count: 1 }),
      i18n.t('groups:list.meta.members', { count: 5 }),
      i18n.t('quiz-editor:check.summary', { errors: 0, warnings: 0 }),
      i18n.t('groups:detail.members.login', { login: 'jana' }),
    ];
    expect(texts.map((text) => text.replaceAll(' ', ' '))).toEqual(expected);
  });
});
