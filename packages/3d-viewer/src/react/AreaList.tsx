import { useTranslation } from '@mish/i18n';
import type { ViewerArea } from './areas';
import styles from './ModelViewer.module.css';

export interface AreaListProps {
  areas: readonly ViewerArea[];
  selected: ViewerArea | null;
  onSelect: (area: ViewerArea) => void;
}

const sameArea = (a: ViewerArea | null, b: ViewerArea) => !!a && a.textureId === b.textureId && a.color === b.color;

/**
 * The keyboard (and screen reader, and no-WebGL) alternative to clicking an area on the model (#20, #39): every area
 * as a toggle button. Selecting one does exactly what a click on that colour does.
 */
export function AreaList({ areas, selected, onSelect }: AreaListProps) {
  const { t } = useTranslation('viewer');
  if (areas.length === 0) return null;
  return (
    <div className={styles.areas} role="group" aria-label={t('areas.label')}>
      <ul className={styles.areaList}>
        {areas.map((area) => (
          <li key={`${area.textureId}:${area.color}`}>
            <button
              type="button"
              className={styles.area}
              aria-pressed={sameArea(selected, area)}
              onClick={() => onSelect(area)}
            >
              <span className={styles.swatch} style={{ backgroundColor: area.color }} aria-hidden="true" />
              {area.label}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
