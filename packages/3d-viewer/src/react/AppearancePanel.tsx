import { useId, useState, type ChangeEvent } from 'react';
import { useTranslation } from '@mish/i18n';
import type { BackgroundSpec } from '../scene/types';
import { IconButton, PadIcon } from './ViewerControls';
import styles from './ModelViewer.module.css';

export interface AppearancePanelProps {
  /** Highlight strength 0–1 (default 0.5). */
  maskOpacity: number;
  onMaskOpacityChange: (opacity: number) => void;
  /** `null` = default background (the container's token colour). */
  onBackgroundChange: (spec: BackgroundSpec | null) => void;
}

type BackgroundKind = 'default' | 'color' | 'image';

/**
 * "Vzhled" (VUI): highlight transparency and the scene background, in its own panel on the left edge of the stage,
 * folded by default to one icon button (it is set rarely; the camera panel keeps the room). The toggle says whether it
 * is open (`aria-expanded`) and which panel it opens (`aria-controls`).
 */
export function AppearancePanel({ maskOpacity, onMaskOpacityChange, onBackgroundChange }: AppearancePanelProps) {
  const { t } = useTranslation('viewer');
  const id = useId();
  const [open, setOpen] = useState(false);
  const [background, setBackground] = useState<BackgroundKind>('default');
  const [color, setColor] = useState('#000000');
  const transparency = Math.round((1 - maskOpacity) * 100);

  const ids = {
    panel: `${id}-appearance`,
    opacity: `${id}-opacity`,
    background: `${id}-background`,
    color: `${id}-color`,
    image: `${id}-image`,
  };

  const changeBackground = (event: ChangeEvent<HTMLSelectElement>) => {
    const kind = event.target.value as BackgroundKind;
    setBackground(kind);
    if (kind === 'default') onBackgroundChange(null);
    if (kind === 'color') onBackgroundChange({ type: 'color', value: color });
  };

  const changeImage = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') onBackgroundChange({ type: 'image', value: reader.result });
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className={styles.appearanceDock} data-open={open}>
      <IconButton
        variant="secondary"
        className={styles.appearanceToggle}
        label={open ? t('appearance.hide') : t('appearance.show')}
        aria-expanded={open}
        aria-controls={ids.panel}
        dismissOnPress
        onPress={() => setOpen((v) => !v)}
      >
        <PadIcon name="appearance" />
      </IconButton>

      <div id={ids.panel} className={styles.appearance} role="group" aria-label={t('appearance.group')} hidden={!open}>
        <label htmlFor={ids.opacity} className={styles.label}>
          {t('appearance.opacity')}
        </label>
        <div className={styles.row}>
          <input
            id={ids.opacity}
            type="range"
            min={0}
            max={100}
            step={1}
            value={transparency}
            className={styles.range}
            onChange={(e) => onMaskOpacityChange(1 - Number(e.target.value) / 100)}
          />
          <output htmlFor={ids.opacity} className={styles.value}>
            {t('appearance.opacityValue', { value: transparency })}
          </output>
        </div>

        <label htmlFor={ids.background} className={styles.label}>
          {t('appearance.background')}
        </label>
        <select id={ids.background} className={styles.field} value={background} onChange={changeBackground}>
          <option value="default">{t('appearance.backgroundDefault')}</option>
          <option value="color">{t('appearance.backgroundColor')}</option>
          <option value="image">{t('appearance.backgroundImage')}</option>
        </select>

        {background === 'color' ? (
          <>
            <label htmlFor={ids.color} className={styles.label}>
              {t('appearance.color')}
            </label>
            <input
              id={ids.color}
              type="color"
              className={styles.field}
              value={color}
              onChange={(e) => {
                setColor(e.target.value);
                onBackgroundChange({ type: 'color', value: e.target.value });
              }}
            />
          </>
        ) : null}

        {background === 'image' ? (
          <>
            <label htmlFor={ids.image} className={styles.label}>
              {t('appearance.image')}
            </label>
            <input id={ids.image} type="file" accept="image/*" className={styles.field} onChange={changeImage} />
          </>
        ) : null}
      </div>
    </div>
  );
}
