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
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Minus,
  Plus,
  RotateCcw,
  type LucideIcon,
} from 'lucide-react';
import type { ButtonProps } from '@mish/ui/button';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import type { CameraActions } from '../scene/CameraActions';
import type { BackgroundSpec } from '../scene/types';
import styles from './ModelViewer.module.css';

type PadIconName = 'up' | 'down' | 'left' | 'right' | 'zoomIn' | 'zoomOut' | 'reset' | 'collapse' | 'expand';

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
};

/** Decorative glyph; the button's accessible name comes from `aria-label` (a glyph is not a name). */
function PadIcon({ name }: { name: PadIconName }) {
  const Glyph = icons[name];
  return <Glyph className={styles.padIcon} strokeWidth={1.75} aria-hidden="true" focusable="false" />;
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
function IconButton({ label, children, className, dismissOnPress = false, ...props }: IconButtonProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const visible = (hovered || focused) && !dismissed;
  const tipRef = useRef<HTMLSpanElement>(null);
  const [shift, setShift] = useState(0);

  // Keep the shown tooltip inside the scene stage, which clips (overflow: hidden): centred over its button, then moved
  // in from whichever edge it would cross (DEVCR-V3 T1: at 320 px two tooltips lost text).
  useLayoutEffect(() => {
    const tip = tipRef.current;
    const bounds = tip?.closest('[data-tip-bounds]')?.getBoundingClientRect();
    if (!visible || !tip || !bounds) return;
    const rect = tip.getBoundingClientRect();
    const left = rect.left - shift;
    const right = rect.right - shift;
    let next = 0;
    if (right > bounds.right) next = bounds.right - right;
    if (left + next < bounds.left) next = bounds.left - left;
    if (next !== shift) setShift(next);
  }, [visible, shift]);

  useEffect(() => {
    if (!visible) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDismissed(true);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [visible]);

  return (
    <span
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
        {label}
      </span>
    </span>
  );
}

interface PadButtonProps {
  icon: PadIconName;
  label: string;
  area: string;
  action: () => void;
  /** The centring button has nothing to repeat. */
  repeat?: boolean;
}

/**
 * One pad button. One step per press – mouse, touch, Enter or Space alike (React Aria) – and a run of steps while it
 * is held. The old panel listened to mouse events only, so Enter and Space did nothing on the arrows.
 */
function PadButton({ icon, label, area, action, repeat = true }: PadButtonProps) {
  const repeatHandlers = useRepeat(action);
  const pressProps = repeat ? repeatHandlers : { onPress: action };
  return (
    <span className={styles.padCell} data-area={area}>
      <IconButton label={label} className={styles.padButton} {...pressProps}>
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
}

type BackgroundKind = 'default' | 'color' | 'image';

/**
 * Model controls (port of the old GUIManager panel): camera pad, keyboard hint lives with the canvas, and an
 * appearance section with the highlight transparency and the background. Texts from the `viewer` namespace.
 */
export function ViewerControls({ actions, maskOpacity, onMaskOpacityChange, onBackgroundChange }: ViewerControlsProps) {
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

  const noop = () => undefined;
  const act = (name: keyof CameraActions) => () => (actions ? actions[name]() : noop());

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
      <IconButton
        variant="quiet"
        className={styles.collapse}
        label={open ? t('controls.hide') : t('controls.show')}
        aria-expanded={open}
        aria-controls={ids.panel}
        dismissOnPress
        onPress={() => setOpen((v) => !v)}
      >
        <PadIcon name={open ? 'collapse' : 'expand'} />
        {/* #255: on a touch phone there is no hover tooltip – the folded panel says in words what it holds. */}
        <span className={styles.collapseText} aria-hidden="true">
          {open ? t('controls.hide') : t('controls.show')}
        </span>
      </IconButton>

      <div id={ids.panel} className={styles.panel} hidden={!open}>
        <div className={styles.pad} data-testid="camera-pad">
          {/* DOM order = visual order (WCAG 2.4.3): the grid rows left to right. */}
          <PadButton icon="zoomOut" area="zoomOut" label={t('controls.zoomOut')} action={act('zoomOut')} />
          <PadButton icon="up" area="up" label={t('controls.rotateUp')} action={act('rotateUp')} />
          <PadButton icon="zoomIn" area="zoomIn" label={t('controls.zoomIn')} action={act('zoomIn')} />
          <PadButton icon="left" area="left" label={t('controls.rotateLeft')} action={act('rotateLeft')} />
          <PadButton icon="reset" area="reset" label={t('controls.reset')} action={act('reset')} repeat={false} />
          <PadButton icon="right" area="right" label={t('controls.rotateRight')} action={act('rotateRight')} />
          <PadButton icon="down" area="down" label={t('controls.rotateDown')} action={act('rotateDown')} />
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
