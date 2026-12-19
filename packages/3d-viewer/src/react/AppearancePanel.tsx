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
  /**
   * The "Popisky oblastí" toggle beside the appearance toggle (#286); absent = no toggle (a host without callouts, any
   * quiz). `aria-pressed`, key L.
   */
  callouts?: { pressed: boolean; onToggle: () => void };
}

type BackgroundKind = 'default' | 'color';

/**
 * "Vzhled" (VUI): highlight transparency and the scene background (the default or a colour; #280 removed the image
 * choice, which never worked on the release and was not wanted), in its own panel on the left edge of the stage,
 * folded by default to one icon button (it is set rarely; the camera panel keeps the room). The toggle says whether it
 * is open (`aria-expanded`) and which panel it opens (`aria-controls`).
 */
export function AppearancePanel({
  maskOpacity,
  onMaskOpacityChange,
  onBackgroundChange,
  callouts,
}: AppearancePanelProps) {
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
  };

  const changeBackground = (event: ChangeEvent<HTMLSelectElement>) => {
    const kind = event.target.value as BackgroundKind;
    setBackground(kind);
    if (kind === 'default') onBackgroundChange(null);
    if (kind === 'color') onBackgroundChange({ type: 'color', value: color });
  };

  return (
    <div className={styles.appearanceDock} data-open={open}>
      <div className={styles.dockBar} data-callout-obstacle="">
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
        {callouts ? (
          <IconButton
            variant="secondary"
            className={styles.appearanceToggle}
            label={t('callouts.toggle')}
            shortcut="callouts"
            aria-pressed={callouts.pressed}
            onPress={callouts.onToggle}
          >
            <PadIcon name="callouts" />
          </IconButton>
        ) : null}
      </div>

      <div
        id={ids.panel}
        className={styles.appearance}
        data-callout-obstacle=""
        role="group"
        aria-label={t('appearance.group')}
        hidden={!open}
      >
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
      </div>
    </div>
  );
}
