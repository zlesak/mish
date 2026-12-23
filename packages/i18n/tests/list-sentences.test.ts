import { describe, expect, it } from 'vitest';
import { createI18n } from '../src/i18n';

/**
 * A dialog reads its sentences on opening, but not a list of more than five items after them. So the sentence before
 * such a list ends as a sentence of its own and says how many there are.
 */
const SENTENCES = [
  'chapters:editor.publishDialog.warnings',
  'chapters:editor.deleteDialog.quizzes',
  'chapters:editor.history.confirmModels',
  'models:detail.deleteDialog.used',
  'models:detail.deleteDialog.usedQuizzes',
  'models:detail.unpublishDialog.used',
  'models:detail.unpublishDialog.usedQuizzes',
  'models:form.warningsDialog.text',
];

describe.each(['cs', 'en'] as const)('a sentence before a long list (%s)', (language) => {
  it.each(SENTENCES)('%s is a full sentence with the count', async (key) => {
    const i18n = await createI18n({ language });
    await i18n.loadNamespaces(['chapters', 'models']);
    for (const count of [1, 3, 7]) {
      const text = i18n.t(key, { count, version: 'X' });
      expect(text).toMatch(/\.$/);
      // Czech and English say the one heading without its number.
      if (count > 1 || !key.endsWith('confirmModels')) expect(text).toContain(String(count));
    }
  });
});
