import { useTranslation } from '@mish/i18n';
import { areaName, areaText, findArea, visibleAreas, type AreaLabels, type ViewerArea } from './areas';
import type { ViewerSettings } from './viewerProps';
import styles from './ModelViewer.module.css';

type Translate = ReturnType<typeof useTranslation>['t'];

/** "Vybraná oblast: …" in the mode's words; letters mode never reads `label`. */
export function selectedText(
  area: ViewerArea | null | undefined,
  offered: readonly ViewerArea[],
  mode: AreaLabels,
  t: Translate,
): string | null {
  if (!area) return null;
  if (mode === 'letters') return area.letter ? t('areas.selectedLetter', { letter: area.letter }) : null;
  return area.label ? t('areas.selected', { name: areaName(area, offered, t) }) : null;
}

/** The correct area in words, so a result does not rest on the outline alone (#40). */
export function CorrectAreaNote({
  areas,
  correctArea,
  areaLabels,
  onModel = true,
  failed = false,
}: {
  areas: readonly ViewerArea[];
  correctArea: ViewerSettings['correctArea'];
  areaLabels: AreaLabels;
  /** The scene draws the outline (not the no-WebGL fallback): the legend says how it looks. */
  onModel?: boolean;
  /** The highlight could not be drawn, the outline with it. */
  failed?: boolean;
}) {
  const { t } = useTranslation('viewer');
  const area = correctArea ? findArea(visibleAreas(areas, areaLabels), correctArea.textureId, correctArea.color) : null;
  const text = area ? areaText(area, areaLabels) : '';
  return text ? (
    <p className={styles.correctNote} data-testid="correct-area">
      {failed
        ? `${t('areas.correct', { name: text })}. ${t('areas.highlightFailed')}`
        : onModel
          ? `${t('areas.correct', { name: text })}. ${t('areas.legendCorrect')}`
          : t('areas.correct', { name: text })}
    </p>
  ) : null;
}

/** How the selection looks when it is drawn on the areas texture (#251): the shape alone does not say it. */
export function SelectionLegend({ shown, selected }: { shown: boolean; selected: boolean }) {
  const { t } = useTranslation('viewer');
  return shown && selected ? (
    <p className={styles.hint} data-testid="selection-legend">
      {t('areas.legendSelected')}
    </p>
  ) : null;
}
