import { useId, useState, type ChangeEvent, useImperativeHandle, useRef, type Ref } from 'react';
import { useTranslation } from '@mish/i18n';
import type { BackgroundSpec, PartsTextureMode } from '../scene/types';
import { BelowBar } from './BelowBar';
import { IconButton, PadIcon } from './ViewerControls';
import styles from './ModelViewer.module.css';

export interface AppearancePanelHandle {
  isOpen(): boolean;
  /** The focus is in the opened panel or on its button. */
  hasFocus(): boolean;
  close(): void;
  /** It is to be open, whether there is room for it or not. */
  wanted(): boolean;
  /** Closes it also where it is only set aside for lack of room. */
  drop(): void;
}

export interface AppearancePanelProps {
  ref?: Ref<AppearancePanelHandle>;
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
  /** There is no room for it beside the panel: closed for as long. */
  aside?: boolean;
  /** On a phone: where the opened panel stands, after the bar. */
  below?: Element | null | undefined;
  /** The person opens (`true`) or closes it: what shares its place makes room (#668). */
  onChoose?: (opened: boolean) => void;
  /**
   * "Textura oblastí" (#455): an areas texture as it is, or with the main texture showing between its areas; absent =
   * not offered (no texture switch, any quiz, no WebGL 2).
   */
  partsTexture?: {
    mode: PartsTextureMode;
    onChange: (mode: PartsTextureMode) => void;
    /**
     * Why areas textures show as they are: `texture` = the shown one cannot be shown over the main texture (no CSV for
     * it, or one that does not describe it; the option is disabled), `failed` = it could not be shown this time.
     */
    note?: 'texture' | 'failed' | null;
  };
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
  aside = false,
  below,
  onChoose,
  onBackgroundChange,
  callouts,
  partsTexture,
  ref,
}: AppearancePanelProps) {
  const { t } = useTranslation('viewer');
  const id = useId();
  const [wanted, setWanted] = useState(false);
  const open = wanted && !aside;
  const [background, setBackground] = useState<BackgroundKind>('default');
  const [color, setColor] = useState('#000000');
  const panelRef = useRef<HTMLDivElement>(null);
  const ids = {
    panel: `${id}-appearance`,
    opacity: `${id}-opacity`,
    background: `${id}-background`,
    color: `${id}-color`,
    parts: `${id}-parts`,
    partsNote: `${id}-parts-note`,
  };
  useImperativeHandle(ref, () => ({
    isOpen: () => open,
    hasFocus: () =>
      !!panelRef.current?.contains(document.activeElement) ||
      document.activeElement?.getAttribute('aria-controls') === ids.panel,
    close: () => setWanted(false),
    wanted: () => wanted,
    drop: () => setWanted(false),
  }));
  const transparency = Math.round((1 - maskOpacity) * 100);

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
          onPress={() => {
            onChoose?.(!open);
            setWanted(!open);
          }}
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

      <BelowBar below={below}>
        <div
          ref={panelRef}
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

          {partsTexture ? (
            <>
              <label htmlFor={ids.parts} className={styles.label}>
                {t('appearance.partsTexture')}
              </label>
              <div>
                <select
                  id={ids.parts}
                  className={styles.field}
                  value={partsTexture.mode}
                  aria-describedby={partsTexture.note ? ids.partsNote : undefined}
                  onChange={(e) => partsTexture.onChange(e.target.value as PartsTextureMode)}
                >
                  <option value="as-is">{t('appearance.partsAsIs')}</option>
                  <option value="over-main" disabled={partsTexture.note === 'texture'}>
                    {t('appearance.partsOverMain')}
                  </option>
                </select>
                {/* Always there (a polite status is announced when its text changes), empty without a note. */}
                <p id={ids.partsNote} className={styles.hint} role="status">
                  {partsTexture.note === 'texture'
                    ? t('appearance.partsNotHere')
                    : partsTexture.note === 'failed'
                      ? t('appearance.partsFailed')
                      : null}
                </p>
              </div>
            </>
          ) : null}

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
      </BelowBar>
    </div>
  );
}
