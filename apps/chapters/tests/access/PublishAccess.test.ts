import { beforeAll, describe, expect, it } from 'vitest';
import { createI18n, type I18n, type UiLanguage } from '@mish/i18n';

describe('the choice of a student', () => {
  const languages: Record<string, I18n> = {};
  beforeAll(async () => {
    for (const lng of ['cs', 'en'] as UiLanguage[])
      languages[lng] = await createI18n({ namespaces: ['access', 'common'], language: lng });
  });

  // The count belongs to the note of a full list, which stands above the hint.
  it.each(['cs', 'en'])('%s: the hint under the list does not say the count again', (lng) => {
    const t = languages[lng]!.getFixedT(lng);
    expect(t('common:partial.people', { max: 20 })).toContain('20');
    expect(t('access:picker.hint')).not.toContain('20');
  });
});
