import { useTranslation } from '@mish/i18n';
import { areaText, visibleAreas, type AreaLabels, type ViewerArea } from './areas';
import { SearchCombobox } from './SearchCombobox';

export interface AreaListProps {
  areas: readonly ViewerArea[];
  selected: ViewerArea | null;
  /** An area was chosen; `null` = the user cleared the selection ("Zrušit výběr oblasti"). */
  onSelect: (area: ViewerArea | null) => void;
  /** `letters`: options show and are named "Oblast C" only, never by `label` (#41). */
  areaLabels?: AreaLabels;
}

const areaKey = (area: ViewerArea) => `${area.textureId}:${area.color}`;
const areaColor = (area: ViewerArea) => area.color;

/**
 * The keyboard (and screen reader, and no-WebGL) alternative to clicking an area on the model (#20, #39): a combobox
 * with search over the areas of the shown texture (#243 – a model may have dozens, a row of buttons did not scale).
 * Choosing does exactly what a click on that colour does; the clear button is the only way to deselect.
 */
export function AreaList({ areas: allAreas, selected, onSelect, areaLabels = 'names' }: AreaListProps) {
  const { t } = useTranslation('viewer');
  const areas = visibleAreas(allAreas, areaLabels);
  if (areas.length === 0) return null;
  const name = (area: ViewerArea) => {
    if (areaLabels === 'letters') return t('areas.letterLabel', { letter: area.letter });
    const text = areaText(area, 'names');
    const repeated = areas.some((other) => other.textureId !== area.textureId && areaText(other, 'names') === text);
    return repeated && area.textureName ? t('areas.inTexture', { name: text, texture: area.textureName }) : text;
  };
  return (
    <SearchCombobox
      label={t('areas.label')}
      placeholder={t('areas.placeholder')}
      options={areas}
      optionKey={areaKey}
      optionName={name}
      swatch={areaColor}
      selected={selected}
      onSelect={onSelect}
      clearLabel={t('areas.clear')}
      openLabel={t('areas.open')}
      resultsText={(count) => t('areas.results', { count })}
      noneText={t('areas.none')}
    />
  );
}
