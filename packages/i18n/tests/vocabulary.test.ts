// NAV-028: one vocabulary for the five kinds (chapter, model, quiz, course, group) in every module.
import { describe, expect, it } from 'vitest';
import { createI18n } from '../src/i18n';

const NAMESPACES = ['common', 'chapters', 'models', 'quizzes', 'quiz-editor', 'courses', 'groups', 'dashboard'];

const WORDS: Record<'cs' | 'en', Record<string, readonly string[]>> = {
  cs: {
    'Nová kapitola': ['chapters:list.create', 'chapters:editor.title.create', 'dashboard:drafts.newChapter'],
    'Nový kvíz': ['quizzes:list.create', 'quiz-editor:create.title', 'dashboard:drafts.newQuiz'],
    'Nový kurz': ['courses:list.create', 'dashboard:courses.create'],
    'Uložit koncept': [
      'chapters:editor.actions.saveDraft',
      'chapters:editor.leave.saveDraft',
      'models:form.saveDraft',
      'quiz-editor:bar.saveDraft',
      'quiz-editor:leave.saveDraft',
      'courses:editor.saveDraft',
    ],
    Publikovat: [
      'chapters:editor.actions.publish',
      'models:form.publish',
      'models:detail.publish',
      'quiz-editor:bar.publish',
      'quizzes:detail.teacher.publish',
      'courses:editor.publish',
    ],
    'Uložit změny': [
      'chapters:editor.actions.savePublished',
      'chapters:editor.leave.savePublished',
      'models:form.save',
      'quiz-editor:bar.savePublished',
      'quiz-editor:leave.savePublished',
      'courses:editor.save',
      'groups:detail.edit.submit',
    ],
    'Zrušit úpravy': ['chapters:editor.actions.cancel', 'quiz-editor:bar.cancel', 'models:form.discard'],
    Ponechat: ['common:delete.keep'],
    'Upravit kapitolu': ['chapters:reader.edit', 'chapters:editor.title.edit'],
    'Upravit model': ['models:detail.edit'],
    'Upravit kvíz': ['quizzes:detail.teacher.edit', 'quiz-editor:edit.title'],
    'Upravit kurz': ['courses:page.edit', 'courses:editor.editTitle'],
    'Smazat kapitolu': ['chapters:editor.actions.delete', 'chapters:editor.deleteDialog.confirm'],
    'Smazat model': ['models:detail.delete', 'models:detail.deleteDialog.confirm'],
    'Smazat kvíz': ['quizzes:detail.teacher.delete', 'quizzes:detail.teacher.deleteDialog.confirm'],
    'Smazat kurz': ['courses:editor.delete.button', 'courses:editor.delete.confirm'],
    'Smazat skupinu': ['groups:detail.delete.button', 'groups:detail.delete.confirm'],
  },
  en: {
    'Save draft': [
      'chapters:editor.actions.saveDraft',
      'chapters:editor.leave.saveDraft',
      'models:form.saveDraft',
      'quiz-editor:bar.saveDraft',
      'quiz-editor:leave.saveDraft',
      'courses:editor.saveDraft',
    ],
    Publish: ['chapters:editor.actions.publish', 'quiz-editor:bar.publish', 'courses:editor.publish'],
    'Save changes': [
      'chapters:editor.actions.savePublished',
      'models:form.save',
      'quiz-editor:bar.savePublished',
      'courses:editor.save',
      'groups:detail.edit.submit',
    ],
    'Discard changes': ['chapters:editor.actions.cancel', 'quiz-editor:bar.cancel', 'models:form.discard'],
    Keep: ['common:delete.keep'],
  },
};

/** The question of deleting: its title names the thing. */
const QUESTIONS = [
  'chapters:editor.deleteDialog.title',
  'models:detail.deleteDialog.title',
  'quizzes:detail.teacher.deleteDialog.title',
  'courses:editor.delete.title',
  'groups:detail.delete.title',
];

describe.each(['cs', 'en'] as const)('the vocabulary (%s)', (language) => {
  const load = async () => {
    const i18n = await createI18n({ language });
    await i18n.loadNamespaces(NAMESPACES);
    return i18n;
  };

  it.each(Object.entries(WORDS[language]))('says "%s"', async (word, keys) => {
    const i18n = await load();
    expect(keys.map((key) => i18n.t(key))).toEqual(keys.map(() => word));
  });

  it.each(QUESTIONS)('%s asks about the named thing', async (key) => {
    const i18n = await load();
    const asked = language === 'cs' ? /^Smazat \S+ „X“\?$/ : /^Delete the \S+ “X”\?$/;
    expect(i18n.t(key, { name: 'X' })).toMatch(asked);
  });
});
