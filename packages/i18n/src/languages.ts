/** Shipped languages: `cs` is the source and is complete (I18N-001), `en` has the same keys (#109). */
export const languages = ['cs', 'en'] as const;
export type Language = (typeof languages)[number];
export const defaultLanguage: Language = 'cs';

/**
 * Pseudo-locale for tests (#109): Czech texts with extra accents and ~40 % longer, in ⟦ ⟧. A text without the brackets
 * on the screen is hard-coded; a clipped bracket is overflow. `XA` is the private-use region of BCP 47, so Intl still
 * formats numbers, dates and plurals as Czech. Its catalog `locales/cs-XA` is generated from cs (generate:pseudo) and
 * check:i18n fails when it is stale.
 */
export const pseudoLanguage = 'cs-XA';
export type UiLanguage = Language | typeof pseudoLanguage;
export const uiLanguages: readonly UiLanguage[] = [...languages, pseudoLanguage];

export const isUiLanguage = (value: unknown): value is UiLanguage =>
  typeof value === 'string' && (uiLanguages as readonly string[]).includes(value);
