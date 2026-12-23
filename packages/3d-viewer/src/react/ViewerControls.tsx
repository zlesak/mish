import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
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
  CircleQuestionMark,
  Crosshair,
  Gamepad2,
  Maximize,
  Minimize,
  Minus,
  Move,
  Palette,
  Plus,
  RotateCcw,
  Tag,
  type LucideIcon,
} from 'lucide-react';
import type { ButtonProps } from '@mish/ui/button';
import { useTranslation } from '@mish/i18n';
import { useHoverIntent } from './useHoverIntent';
import { Button } from '@mish/ui/button';
import { Toggletip } from '@mish/ui/toggletip';
import { ARIA_SHORTCUTS, SHORTCUT_LABELS, type CameraActions, type ShortcutCommand } from '../scene/CameraActions';
import styles from './ModelViewer.module.css';

type PadIconName =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'zoomIn'
  | 'zoomOut'
  | 'reset'
  | 'controls'
  | 'panMode'
  | 'panUp'
  | 'panDown'
  | 'panLeft'
  | 'panRight'
  | 'focus'
  | 'fullscreen'
  | 'exitFullscreen'
  | 'appearance'
  | 'callouts'
  | 'help';

// Lucide (design system: Ikony), one component per icon so only these are bundled.
const icons: Record<PadIconName, LucideIcon> = {
  up: ChevronUp,
  down: ChevronDown,
  left: ChevronLeft,
  right: ChevronRight,
  zoomIn: Plus,
  zoomOut: Minus,
  reset: RotateCcw,
  // #280: the panel's toggle – a controller, for "steer the camera" (the palette is "Vzhled").
  controls: Gamepad2,
  // The pad's switch from rotating to panning: the four-way move arrows.
  panMode: Move,
  // Pan: straight arrows, so they do not read as the rotation chevrons.
  panUp: ArrowUp,
  panDown: ArrowDown,
  panLeft: ArrowLeft,
  panRight: ArrowRight,
  focus: Crosshair,
  fullscreen: Maximize,
  exitFullscreen: Minimize,
  appearance: Palette,
  // #286: the area callouts' toggle – a label.
  callouts: Tag,
  // #452: the control help behind a "?".
  help: CircleQuestionMark,
};

/** Decorative glyph; the button's accessible name comes from `aria-label` (a glyph is not a name). */
export function PadIcon({ name }: { name: PadIconName }) {
  const Glyph = icons[name];
  return <Glyph className={styles.padIcon} strokeWidth={1.75} aria-hidden="true" focusable="false" />;
}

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
export function IconButton({
  label,
  children,
  className,
  dismissOnPress = false,
  shortcut,
  ...props
}: IconButtonProps) {
  // #452: a toggle (aria-pressed) wears the shared pressed style, so its state shows without a screen reader.
  const toggleClass = props['aria-pressed'] === undefined ? undefined : styles.toggle;
  const { t } = useTranslation('viewer');
  const tip = shortcut ? t('controls.shortcut', { label, key: SHORTCUT_LABELS[shortcut] }) : label;
  const { hovered, handlers: hoverHandlers } = useHoverIntent();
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
      {...hoverHandlers}
      onPointerEnter={(event) => {
        hoverHandlers.onPointerEnter(event);
        setDismissed(false);
      }}
    >
      <Button
        variant="secondary"
        {...props}
        onPress={(event) => {
          if (dismissOnPress) setDismissed(true);
          props.onPress?.(event);
        }}
        aria-label={label}
        className={[className, toggleClass].filter(Boolean).join(' ') || undefined}
        onFocusChange={(isFocused) => {
          // A mouse press focuses the button too: its tooltip is for the keyboard focus only (the pointer has its own).
          setFocused(isFocused && !!anchorRef.current?.querySelector(':focus-visible'));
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
  /** "Zaměřit oblast" (#268): flies the camera back to the selected area. */
  onFocusArea?: () => void;
  /** An area is selected: without one "Zaměřit oblast" is disabled. */
  canFocusArea?: boolean;
  /** No model to steer (#614): the panel closes and its toggle is disabled; fullscreen stays. */
  isDisabled?: boolean;
  /** Fullscreen of the scene stage (#268); without it there is no fullscreen button. */
  fullscreen?: { active: boolean; onToggle: () => void };
  /**
   * The control help (#452): a "?" button in the bar, after fullscreen, whose panel shows `content`. `describedBy`: the
   * id of the same text kept in the DOM (the canvas description), so a screen reader hears it on the button too.
   * `container`: where the panel is rendered – the viewer's fullscreen element, so it shows in native fullscreen.
   */
  help?: { content: ReactNode; describedBy?: string; container?: Element | null };
}

/** The stylesheet's narrow layout (`@media (width < 40rem)`): the camera panel lies below the model there. */
const NARROW = '(width < 40rem)';
const narrowQuery = () => (typeof window.matchMedia === 'function' ? window.matchMedia(NARROW) : null);
function useNarrow(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = narrowQuery();
      query?.addEventListener('change', onChange);
      return () => query?.removeEventListener('change', onChange);
    },
    () => narrowQuery()?.matches ?? false,
    () => false,
  );
}

/** The four directions of the pad, in its visual (and tab) order between the other buttons. */
const DIRECTIONS = ['Up', 'Left', 'Right', 'Down'] as const;
type Direction = (typeof DIRECTIONS)[number];
const AREAS: Record<Direction, 'up' | 'left' | 'right' | 'down'> = {
  Up: 'up',
  Left: 'left',
  Right: 'right',
  Down: 'down',
};

/**
 * Model controls (port of the old GUIManager panel, extended in #268, made compact in #280): a bar with the panel
 * toggle and fullscreen, and the panel – one 3 × 3 pad.
 *
 * #280: the panel was two pads side by side (about 356 px wide) and open from the start on a wide screen. Now it is
 * closed on every screen until its toggle (a controller icon; `aria-expanded`, `aria-controls`, a tooltip) opens it,
 * and holds one pad (about 208 px with the bar): the four directions with zoom out and in in the top corners, "Výchozí
 * pohled" and "Zaměřit oblast" in the bottom corners, and in the middle a switch that turns the four directions from
 * rotating to panning (`aria-pressed`; the same four buttons, renamed, with straight arrows instead of chevrons). The
 * keyboard needs no switch: arrows rotate, Shift + arrows pan. Fullscreen stays in the bar, so it is reachable with
 * the panel closed.
 *
 * The preset views are the view cube's faces and the appearance has its own panel on the left (VUI: `ViewCube`,
 * `AppearancePanel`). Every button names its canvas shortcut in its tooltip; the keyboard help is the canvas's
 * description and, since #452, the panel of the "?" button at the end of the bar (`help`).
 * Texts from the `viewer` namespace.
 */
export function ViewerControls({
  actions,
  onFocusArea,
  canFocusArea = false,
  isDisabled,
  fullscreen,
  help,
}: ViewerControlsProps) {
  const { t } = useTranslation('viewer');
  const id = useId();
  const [opened, setOpen] = useState(false);
  const open = opened && !isDisabled;
  const [panning, setPanning] = useState(false);
  // #452: the help opens where it covers none of the camera panel. On a wide stage to the left of "?" (the panel sits
  // in the bottom right corner; above "?" are the toggle and fullscreen). On a phone the panel spans the stage below
  // the model – a row folded, a column beside the pad opened – so the help opens above the whole panel, over the model.
  const narrow = useNarrow();
  const controlsRef = useRef<HTMLDivElement>(null);

  const ids = { panel: `${id}-panel` };

  const act = (name: Exclude<keyof CameraActions, 'view'>) => () => actions?.[name]();

  // Each key written out (not built from the command): the i18n check finds the texts in use by their keys.
  const labels = {
    rotateUp: t('controls.rotateUp'),
    rotateDown: t('controls.rotateDown'),
    rotateLeft: t('controls.rotateLeft'),
    rotateRight: t('controls.rotateRight'),
    panUp: t('controls.panUp'),
    panDown: t('controls.panDown'),
    panLeft: t('controls.panLeft'),
    panRight: t('controls.panRight'),
  };

  /** One of the four directions: rotates or pans, by the pad's switch. The element stays, so a focus on it does too. */
  const direction = (to: Direction) => {
    const command = `${panning ? 'pan' : 'rotate'}${to}` as const;
    return (
      <PadButton
        icon={panning ? `pan${to}` : AREAS[to]}
        area={AREAS[to]}
        shortcut={command}
        label={labels[command]}
        action={act(command)}
      />
    );
  };

  const [up, left, right, down] = DIRECTIONS.map(direction);

  return (
    <div
      ref={controlsRef}
      className={styles.controls}
      role="group"
      aria-label={t('controls.group')}
      data-open={open}
      data-camera-panel=""
      data-callout-obstacle=""
    >
      <div className={styles.bar}>
        <IconButton
          variant="quiet"
          className={styles.collapse}
          label={open ? t('controls.hide') : t('controls.show')}
          aria-expanded={open}
          aria-controls={ids.panel}
          isDisabled={isDisabled}
          dismissOnPress
          onPress={() => setOpen((v) => !v)}
        >
          <PadIcon name="controls" />
          {/* #255: on a touch phone there is no hover tooltip – the folded toggle says in a word what it opens (CSS);
              #452 QA D2: one word, part of its name (label in name), so it fits a 320 px bar beside fullscreen and "?". */}
          <span className={styles.collapseText} aria-hidden="true">
            {open ? null : t('controls.showShort')}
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
        {help ? (
          <Toggletip
            label={t('controls.help')}
            icon={<PadIcon name="help" />}
            placement={narrow ? 'top end' : 'start bottom'}
            {...(narrow ? { anchorRef: controlsRef } : {})}
            portalContainer={help.container ?? null}
            {...(help.describedBy ? { 'aria-describedby': help.describedBy } : {})}
          >
            <p>{help.content}</p>
          </Toggletip>
        ) : null}
      </div>

      <div id={ids.panel} className={styles.panel} hidden={!open}>
        <div className={styles.pad} data-testid="camera-pad" data-mode={panning ? 'pan' : 'rotate'}>
          {/* DOM order = visual order (WCAG 2.4.3): the grid rows left to right. */}
          <PadButton
            icon="zoomOut"
            area="zoomOut"
            shortcut="zoomOut"
            label={t('controls.zoomOut')}
            action={act('zoomOut')}
          />
          {up}
          <PadButton
            icon="zoomIn"
            area="zoomIn"
            shortcut="zoomIn"
            label={t('controls.zoomIn')}
            action={act('zoomIn')}
          />
          {left}
          <span className={styles.padCell} data-area="mode">
            <IconButton
              label={t('controls.panMode')}
              className={styles.padButton}
              aria-pressed={panning}
              onPress={() => setPanning((v) => !v)}
            >
              <PadIcon name="panMode" />
            </IconButton>
          </span>
          {right}
          <PadButton
            icon="reset"
            area="reset"
            shortcut="reset"
            label={t('controls.reset')}
            action={act('reset')}
            repeat={false}
          />
          {down}
          <PadButton
            icon="focus"
            area="focus"
            shortcut="focusArea"
            label={t('controls.focusArea')}
            action={() => onFocusArea?.()}
            repeat={false}
            isDisabled={!onFocusArea || !canFocusArea}
          />
        </div>
      </div>
    </div>
  );
}
