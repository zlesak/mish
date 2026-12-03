import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Crosshair,
  Maximize,
  Minimize,
  Minus,
  Plus,
  RotateCcw,
  type LucideIcon,
} from 'lucide-react';
import type { ButtonProps } from '@mish/ui/button';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import {
  ARIA_SHORTCUTS,
  SHORTCUT_LABELS,
  type CameraActions,
  type ShortcutCommand,
  type ViewPreset,
} from '../scene/CameraActions';
import type { BackgroundSpec } from '../scene/types';
import styles from './ModelViewer.module.css';

type PadIconName =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'zoomIn'
  | 'zoomOut'
  | 'reset'
  | 'collapse'
  | 'expand'
  | 'foldUp'
  | 'foldDown'
  | 'panUp'
  | 'panDown'
  | 'panLeft'
  | 'panRight'
  | 'focus'
  | 'fullscreen'
  | 'exitFullscreen';

// Lucide (design system: Ikony), one component per icon so only these are bundled.
const icons: Record<PadIconName, LucideIcon> = {
  up: ChevronUp,
  down: ChevronDown,
  left: ChevronLeft,
  right: ChevronRight,
  zoomIn: Plus,
  zoomOut: Minus,
  reset: RotateCcw,
  collapse: ChevronRight,
  expand: ChevronLeft,
  // Phones: the panel opens below the bar, so the toggle folds it up / unfolds it down.
  foldUp: ChevronUp,
  foldDown: ChevronDown,
  // Pan: straight arrows, so they do not read as the rotation chevrons.
  panUp: ArrowUp,
  panDown: ArrowDown,
  panLeft: ArrowLeft,
  panRight: ArrowRight,
  focus: Crosshair,
  fullscreen: Maximize,
  exitFullscreen: Minimize,
};

/** Decorative glyph; the button's accessible name comes from `aria-label` (a glyph is not a name). */
function PadIcon({ name, narrow = false }: { name: PadIconName; narrow?: boolean }) {
  const Glyph = icons[name];
  return (
    <Glyph
      className={styles.padIcon}
      strokeWidth={1.75}
      aria-hidden="true"
      focusable="false"
      data-narrow-icon={narrow ? '' : undefined}
    />
  );
}

/** The viewer's narrow layout (ModelViewer.module.css `@media (width < 40rem)`). */
export const NARROW_QUERY = '(width < 40rem)';

/** The screen is narrow now; false where it cannot be told (server, old jsdom). */
const isNarrowScreen = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(NARROW_QUERY).matches;

/** First repeat of a held button after this delay, then every {@link REPEAT_MS}. */
const REPEAT_DELAY_MS = 300;
const REPEAT_MS = 50;

function useRepeat(action: () => void) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
  };
  const start = () => {
    stop();
    action();
    const tick = () => {
      action();
      timerRef.current = setTimeout(tick, REPEAT_MS);
    };
    timerRef.current = setTimeout(tick, REPEAT_DELAY_MS);
  };
  useEffect(() => stop, []);
  return { onPressStart: start, onPressEnd: stop };
}

type IconButtonProps = Omit<ButtonProps, 'children' | 'aria-label'> & {
  label: string;
  children: ReactNode;
  /** Its keyboard shortcut on the canvas (#268): named in the tooltip and in `aria-keyshortcuts`. */
  shortcut?: ShortcutCommand;
  /**
   * Hide the tooltip once pressed (#255): a button that changes its own name and size (the panel toggle) would leave a
   * tooltip measured for the old text; the next hover or focus shows the new one.
   */
  dismissOnPress?: boolean;
};

/**
 * Icon-only button with its tooltip (design system, Ikony: an icon without text has an `aria-label` and a tooltip).
 * The tooltip shows on hover and keyboard focus, hides on Escape without moving the pointer (WCAG 1.4.13) and is
 * visual only (`aria-hidden`): the name is announced once, from `aria-label`.
 */
function IconButton({ label, children, className, dismissOnPress = false, shortcut, ...props }: IconButtonProps) {
  const { t } = useTranslation('viewer');
  const tip = shortcut ? t('controls.shortcut', { label, key: SHORTCUT_LABELS[shortcut] }) : label;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const visible = (hovered || focused) && !dismissed;
  const tipRef = useRef<HTMLSpanElement>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const [shift, setShift] = useState(0);
  const keys = shortcut ? ARIA_SHORTCUTS[shortcut] : null;

  // React Aria's Button passes only known DOM props on (and @mish/ui's takes no ref): aria-keyshortcuts is set on the
  // element itself.
  useLayoutEffect(() => {
    const button = anchorRef.current?.querySelector('button');
    if (!button) return;
    if (keys) button.setAttribute('aria-keyshortcuts', keys);
    else button.removeAttribute('aria-keyshortcuts');
  }, [keys]);

  // Keep the shown tooltip inside the scene stage, which clips (overflow: hidden): centred over its button, then moved
  // in from whichever edge it would cross (DEVCR-V3 T1: at 320 px two tooltips lost text). The centred position comes
  // from the button and the tooltip's layout width, never from the tooltip's own (already shifted) box: subpixel
  // rounding of the transform made that measure-and-shift loop forever at the stage edge (React #185 on the release,
  // #268). Measured again whenever focus or hover changes: the panel may have been laid out anew (narrow ↔ wide).
  useLayoutEffect(() => {
    const tip = tipRef.current;
    const anchor = anchorRef.current;
    const bounds = tip?.closest('[data-tip-bounds]')?.getBoundingClientRect();
    if (!visible || !tip || !anchor || !bounds) return;
    const box = anchor.getBoundingClientRect();
    const centre = (box.left + box.right) / 2;
    const left = centre - tip.offsetWidth / 2;
    const right = centre + tip.offsetWidth / 2;
    let next = 0;
    if (right > bounds.right) next = bounds.right - right;
    if (left + next < bounds.left) next = bounds.left - left;
    setShift(next);
  }, [visible, focused, hovered]);

  useEffect(() => {
    if (!visible) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Consumed: this Escape hides the tooltip only (it must not also leave the fullscreen fallback).
      event.preventDefault();
      setDismissed(true);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [visible]);

  return (
    <span
      ref={anchorRef}
      className={styles.tipAnchor}
      data-tip-anchor=""
      onPointerEnter={() => {
        setHovered(true);
        setDismissed(false);
      }}
      onPointerLeave={() => setHovered(false)}
    >
      <Button
        variant="secondary"
        {...props}
        onPress={(event) => {
          if (dismissOnPress) setDismissed(true);
          props.onPress?.(event);
        }}
        aria-label={label}
        className={className}
        onFocusChange={(isFocused) => {
          setFocused(isFocused);
          if (isFocused) setDismissed(false);
        }}
      >
        {children}
      </Button>
      <span
        ref={tipRef}
        className={styles.tooltip}
        style={{ '--tip-shift': `${shift}px` } as CSSProperties}
        data-tooltip=""
        aria-hidden="true"
        hidden={!visible}
      >
        {tip}
      </span>
    </span>
  );
}

interface PadButtonProps {
  icon: PadIconName;
  label: string;
  area: string;
  action: () => void;
  shortcut: ShortcutCommand;
  /** The centring buttons have nothing to repeat. */
  repeat?: boolean;
  isDisabled?: boolean;
}

/**
 * One pad button. One step per press – mouse, touch, Enter or Space alike (React Aria) – and a run of steps while it
 * is held. The old panel listened to mouse events only, so Enter and Space did nothing on the arrows.
 */
function PadButton({ icon, label, area, action, shortcut, repeat = true, isDisabled }: PadButtonProps) {
  const repeatHandlers = useRepeat(action);
  const pressProps = repeat ? repeatHandlers : { onPress: action };
  return (
    <span className={styles.padCell} data-area={area}>
      <IconButton
        label={label}
        className={styles.padButton}
        shortcut={shortcut}
        isDisabled={isDisabled}
        {...pressProps}
      >
        <PadIcon name={icon} />
      </IconButton>
    </span>
  );
}

export interface ViewerControlsProps {
  /** Camera operations of the scene (the keyboard on the canvas drives the same ones); `null` before init. */
  actions: CameraActions | null;
  /** Highlight strength 0–1 (default 0.5). */
  maskOpacity: number;
  onMaskOpacityChange: (opacity: number) => void;
  /** `null` = default background (the container's token colour). */
  onBackgroundChange: (spec: BackgroundSpec | null) => void;
  /** "Zaměřit oblast" (#268): flies the camera back to the selected area. */
  onFocusArea?: () => void;
  /** An area is selected: without one "Zaměřit oblast" is disabled. */
  canFocusArea?: boolean;
  /** Fullscreen of the scene stage (#268); without it there is no fullscreen button. */
  fullscreen?: { active: boolean; onToggle: () => void };
}

type BackgroundKind = 'default' | 'color' | 'image';

/**
 * Model controls (port of the old GUIManager panel, extended in #268): a bar with the panel toggle and fullscreen, and
 * the panel – the rotate/zoom pad with "Výchozí pohled" in its middle, the pan pad with "Zaměřit oblast" in its
 * middle (level with it), the preset views and the appearance section (highlight transparency, background). Every
 * button names its canvas shortcut in its tooltip; the keyboard hint lives with the canvas. Texts from the `viewer`
 * namespace.
 */
export function ViewerControls({
  actions,
  maskOpacity,
  onMaskOpacityChange,
  onBackgroundChange,
  onFocusArea,
  canFocusArea = false,
  fullscreen,
}: ViewerControlsProps) {
  const { t } = useTranslation('viewer');
  const id = useId();
  // #255: on a phone the panel starts folded – the model gets the width and height, touch rotates it anyway.
  const [open, setOpen] = useState(() => !isNarrowScreen());
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [background, setBackground] = useState<BackgroundKind>('default');
  const [color, setColor] = useState('#000000');
  const transparency = Math.round((1 - maskOpacity) * 100);

  const ids = {
    panel: `${id}-panel`,
    appearance: `${id}-appearance`,
    opacity: `${id}-opacity`,
    background: `${id}-background`,
    color: `${id}-color`,
    image: `${id}-image`,
  };

  const act = (name: Exclude<keyof CameraActions, 'view'>) => () => actions?.[name]();
  const view = (preset: ViewPreset) => () => actions?.view(preset);
  const views: { preset: ViewPreset; label: string }[] = [
    { preset: 'front', label: t('controls.viewFront') },
    { preset: 'side', label: t('controls.viewSide') },
    { preset: 'top', label: t('controls.viewTop') },
    { preset: 'back', label: t('controls.viewBack') },
  ];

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
    <div className={styles.controls} role="group" aria-label={t('controls.group')} data-open={open}>
      <div className={styles.bar}>
        <IconButton
          variant="quiet"
          className={styles.collapse}
          label={open ? t('controls.hide') : t('controls.show')}
          aria-expanded={open}
          aria-controls={ids.panel}
          dismissOnPress
          onPress={() => setOpen((v) => !v)}
        >
          {/* The arrow says where the panel goes: sideways on a wide stage, up/down on a phone (CSS picks one). */}
          <span className={styles.wideIcon}>
            <PadIcon name={open ? 'collapse' : 'expand'} />
          </span>
          <span className={styles.narrowIcon}>
            <PadIcon name={open ? 'foldUp' : 'foldDown'} narrow />
          </span>
          {/* #255: on a touch phone there is no hover tooltip – the toggle says in words what it does. */}
          <span className={styles.collapseText} aria-hidden="true">
            {open ? t('controls.hide') : t('controls.show')}
          </span>
        </IconButton>
        {fullscreen ? (
          <IconButton
            variant="quiet"
            label={fullscreen.active ? t('controls.exitFullscreen') : t('controls.fullscreen')}
            shortcut="fullscreen"
            dismissOnPress
            onPress={fullscreen.onToggle}
          >
            <PadIcon name={fullscreen.active ? 'exitFullscreen' : 'fullscreen'} />
          </IconButton>
        ) : null}
      </div>

      <div id={ids.panel} className={styles.panel} hidden={!open}>
        <div className={styles.pads}>
          <div className={styles.pad} role="group" aria-label={t('controls.rotatePad')} data-testid="camera-pad">
            {/* DOM order = visual order (WCAG 2.4.3): the grid rows left to right. */}
            <PadButton
              icon="zoomOut"
              area="zoomOut"
              shortcut="zoomOut"
              label={t('controls.zoomOut')}
              action={act('zoomOut')}
            />
            <PadButton
              icon="up"
              area="up"
              shortcut="rotateUp"
              label={t('controls.rotateUp')}
              action={act('rotateUp')}
            />
            <PadButton
              icon="zoomIn"
              area="zoomIn"
              shortcut="zoomIn"
              label={t('controls.zoomIn')}
              action={act('zoomIn')}
            />
            <PadButton
              icon="left"
              area="left"
              shortcut="rotateLeft"
              label={t('controls.rotateLeft')}
              action={act('rotateLeft')}
            />
            <PadButton
              icon="reset"
              area="reset"
              shortcut="reset"
              label={t('controls.reset')}
              action={act('reset')}
              repeat={false}
            />
            <PadButton
              icon="right"
              area="right"
              shortcut="rotateRight"
              label={t('controls.rotateRight')}
              action={act('rotateRight')}
            />
            <PadButton
              icon="down"
              area="down"
              shortcut="rotateDown"
              label={t('controls.rotateDown')}
              action={act('rotateDown')}
            />
          </div>
          <div className={styles.panPad} role="group" aria-label={t('controls.panPad')} data-testid="pan-pad">
            <PadButton icon="panUp" area="panUp" shortcut="panUp" label={t('controls.panUp')} action={act('panUp')} />
            <PadButton
              icon="panLeft"
              area="panLeft"
              shortcut="panLeft"
              label={t('controls.panLeft')}
              action={act('panLeft')}
            />
            <PadButton
              icon="focus"
              area="focus"
              shortcut="focusArea"
              label={t('controls.focusArea')}
              action={() => onFocusArea?.()}
              repeat={false}
              isDisabled={!onFocusArea || !canFocusArea}
            />
            <PadButton
              icon="panRight"
              area="panRight"
              shortcut="panRight"
              label={t('controls.panRight')}
              action={act('panRight')}
            />
            <PadButton
              icon="panDown"
              area="panDown"
              shortcut="panDown"
              label={t('controls.panDown')}
              action={act('panDown')}
            />
          </div>
        </div>

        <div className={styles.views} role="group" aria-label={t('controls.views')}>
          {views.map(({ preset, label }) => (
            <IconButton
              key={preset}
              label={label}
              shortcut={`view:${preset}`}
              className={styles.viewButton}
              onPress={view(preset)}
            >
              {label}
            </IconButton>
          ))}
        </div>

        <Button
          variant="secondary"
          className={styles.wide}
          aria-expanded={appearanceOpen}
          aria-controls={ids.appearance}
          onPress={() => setAppearanceOpen((v) => !v)}
        >
          {appearanceOpen ? t('appearance.hide') : t('appearance.show')}
        </Button>

        <div id={ids.appearance} className={styles.appearance} hidden={!appearanceOpen}>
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
    </div>
  );
}
