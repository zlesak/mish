import path from 'node:path';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createI18n } from '../src/i18n';

describe('createI18n (i18next + ICU, R12)', () => {
  it('declines points in Czech: 1 bod / 2 body / 5 bodů (I18N-004)', async () => {
    const { t } = await createI18n({ language: 'cs' });
    expect([0, 1, 2, 3, 4, 5, 21].map((count) => t('common:points', { count }))).toEqual([
      '0 bodů',
      '1 bod',
      '2 body',
      '3 body',
      '4 body',
      '5 bodů',
      '21 bodů',
    ]);
  });

  it('uses English plural rules in en', async () => {
    const { t } = await createI18n({ language: 'en' });
    expect([1, 2, 5].map((count) => t('common:points', { count }))).toEqual(['1 point', '2 points', '5 points']);
  });

  it('pseudo-locale cs-XA: Czech plural rules, bracketed and accented texts', async () => {
    const { t } = await createI18n({ language: 'cs-XA' });
    const two = t('common:points', { count: 2 });
    expect(two).toMatch(/^⟦2 .+⟧$/);
    expect(two).not.toBe('2 body');
    expect(t('common:points', { count: 5 })).not.toBe(two); // still few ≠ other
  });

  it('loads a remote namespace only when asked for (lazy, per remote)', async () => {
    const instance = await createI18n({ language: 'cs' });
    expect(instance.hasLoadedNamespace('models')).toBe(false);
    await instance.loadNamespaces('models');
    expect(instance.hasLoadedNamespace('models')).toBe(true);
    expect(instance.t('models:page.title')).toBe('Modely');
  });
});

describe('the list of what the browser keeps', () => {
  it('separates its Czech items by commas (#995)', () => {
    const file = path.join(__dirname, '../locales/cs/info.json');
    expect(fs.readFileSync(file, 'utf8')).toContain('(mish.viewer.callouts), zobrazení');
  });
});
