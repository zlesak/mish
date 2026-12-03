import { useTranslation } from '@mish/i18n';
import type { FilterComboBoxProps } from './FilterComboBox';

/** The catalogue texts (`common:filterCombo`) every `FilterComboBox` needs, for the field named `label`. */
export function useFilterComboTexts(
  label: string,
): Pick<FilterComboBoxProps, 'label' | 'placeholder' | 'emptyLabel' | 'loadingLabel' | 'selectedCount'> {
  const { t } = useTranslation('common');
  return {
    label,
    placeholder: t('filterCombo.placeholder'),
    emptyLabel: t('filterCombo.empty'),
    loadingLabel: t('filterCombo.loading'),
    selectedCount: (count) => t('filterCombo.count', { count }),
  };
}
