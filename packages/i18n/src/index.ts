// Public API of @mish/i18n (MF singleton, MF-01). Texts: i18next + ICU (ADR 0004 R12); formats: Intl (R11).
// No `Trans`: nothing uses it, and as a shared module it would come with every page (4 kB).
export { I18nextProvider, useTranslation } from 'react-i18next';
export type { i18n as I18n, TFunction } from 'i18next';
export { createI18n, platformNamespaces, type CreateI18nOptions } from './i18n';
export { loadCatalog } from './catalog';
export { catalogFailures, type CatalogFailures } from './failures';
export { hasCatalog, hasFailed, useCatalogs } from './own';
export {
  defaultLanguage,
  isUiLanguage,
  languages,
  pseudoLanguage,
  uiLanguages,
  type Language,
  type UiLanguage,
} from './languages';
export {
  browserTimeZone,
  formatDate,
  formatDateTime,
  formatNumber,
  formatPercentage,
  formattersFor,
  toInstant,
  useFormat,
  type FormatContext,
} from './format';
export { useFullSearchNote, usePartialNote, type PartialItems } from './partial';
export {
  dayRangeToUtc,
  endOfLocalDay,
  instantToLocal,
  localToInstant,
  startOfLocalDay,
  type DayRange,
} from './day-range';
export {
  failureMessage,
  isProblemCode,
  problemCodes,
  problemKey,
  problemMessage,
  problemValues,
  type ProblemCode,
  type ProblemLike,
} from './problem';
