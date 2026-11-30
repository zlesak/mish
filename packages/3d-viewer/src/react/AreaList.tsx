import { useSyncExternalStore } from 'react';
import { useTranslation } from '@mish/i18n';
import { areaText, visibleAreas, type AreaLabels, type ViewerArea } from './areas';
import styles from './ModelViewer.module.css';

export interface AreaListProps {
  areas: readonly ViewerArea[];
  selected: ViewerArea | null;
  onSelect: (area: ViewerArea) => void;
  /** Collapsed behind "Oblasti modelu (N)" on a narrow screen (`ModelViewer` `areaList: 'collapsible'`). */
  collapsible?: boolean;
  /** `letters`: buttons show and are named by the area letter only, never by `label` (#41). */
  areaLabels?: AreaLabels;
}

const sameArea = (a: ViewerArea | null, b: ViewerArea) => !!a && a.textureId === b.textureId && a.color === b.color;

/** Below this width the collapsible area list is folded (the viewer's own narrow layout, ModelViewer.module.css). */
export const NARROW_QUERY = '(width < 40rem)';

const narrowQuery = () =>
  typeof window === 'undefined' || typeof window.matchMedia !== 'function' ? null : window.matchMedia(NARROW_QUERY);

function subscribeNarrow(onChange: () => void): () => void {
  const query = narrowQuery();
  query?.addEventListener('change', onChange);
  return () => query?.removeEventListener('change', onChange);
}

/** The screen is narrow (40rem, as the viewer's layout); false where it cannot be told (server, old jsdom). */
export function useNarrowScreen(): boolean {
  return useSyncExternalStore(
    subscribeNarrow,
    () => narrowQuery()?.matches ?? false,
    () => false,
  );
}

/**
 * The keyboard (and screen reader, and no-WebGL) alternative to clicking an area on the model (#20, #39): every area
 * as a toggle button. Selecting one does exactly what a click on that colour does. Collapsible (M2-8, chapter on a
 * phone): on a narrow screen the list folds into a native disclosure (`<details>`), so the text and the scene are not
 * pushed down by a long list; its summary is a keyboard control whose expanded state screen readers announce.
 */
export function AreaList({
  areas: allAreas,
  selected,
  onSelect,
  collapsible = false,
  areaLabels = 'names',
}: AreaListProps) {
  const { t } = useTranslation('viewer');
  const narrow = useNarrowScreen();
  const areas = visibleAreas(allAreas, areaLabels);
  if (areas.length === 0) return null;
  const letters = areaLabels === 'letters';
  const list = (
    <div className={styles.areas} role="group" aria-label={t('areas.label')}>
      <ul className={styles.areaList}>
        {areas.map((area) => (
          <li key={`${area.textureId}:${area.color}`}>
            <button
              type="button"
              className={styles.area}
              aria-pressed={sameArea(selected, area)}
              {...(letters ? { 'aria-label': t('areas.letterLabel', { letter: area.letter }) } : {})}
              onClick={() => onSelect(area)}
            >
              <span className={styles.swatch} style={{ backgroundColor: area.color }} aria-hidden="true" />
              {areaText(area, areaLabels)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
  if (!collapsible || !narrow) return list;
  return (
    <details className={styles.areaDisclosure} data-testid="area-disclosure">
      <summary className={styles.areaSummary}>{t('areas.toggle', { count: areas.length })}</summary>
      {list}
    </details>
  );
}
