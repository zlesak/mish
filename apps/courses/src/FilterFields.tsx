import { useTranslation } from '@mish/i18n';
import { FilterComboBox, useFilterComboTexts } from '@mish/ui/filter-combo-box';
import type { CourseFilters } from './filters';

export interface FilterFieldsProps {
  values: CourseFilters;
  onChange: (patch: Partial<CourseFilters>) => void;
}

/**
 * Fields of the course listing's "Filtry" panel (#449, as the chapters' #253): Stav for staff (a student's panel is
 * not shown, CRS-030 lists published courses only). Every tick applies at once; both ticked = no filter. Its own chunk
 * (React.lazy in CourseList), so the combo box loads on the first open of the panel, never with the listing.
 */
export default function FilterFields({ values, onChange }: FilterFieldsProps) {
  const { t } = useTranslation('courses');
  const stateTexts = useFilterComboTexts(t('list.filters.state.label'));
  return (
    <FilterComboBox
      {...stateTexts}
      values={values.state}
      onChange={(state) => onChange({ state })}
      options={[
        { id: 'published', label: t('state.published') },
        { id: 'draft', label: t('state.draft') },
      ]}
    />
  );
}
