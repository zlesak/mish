import { useTranslation } from '@mish/i18n';

/**
 * The catalogue text (`common:searchNotice.shortened`) of `SearchNotice` when a listing's search text was shortened to
 * `max` characters (zlesak/mish#391, #409). One text for every listing, like `useFilterComboTexts`.
 */
export function useSearchShortenedText(): (max: number) => string {
  const { t } = useTranslation('common');
  return (max) => t('searchNotice.shortened', { max });
}
