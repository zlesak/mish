import type { CSSProperties, HTMLAttributes, Ref } from 'react';
import styles from './StageCallout.module.css';

export interface StageCalloutProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  text: string;
  /** Which way the chip extends from the line: to the right of it or to the left. */
  side: 'left' | 'right';
  /** Whether the chip is above the point or below it. */
  lift: 'up' | 'down';
  /** The callout is shown (a point turned away from the camera hides it); default hidden, as on the stage. */
  visible?: boolean;
  /** The chip takes clicks (the viewer's callouts select the area; the stage's take none). */
  interactive?: boolean;
  selected?: boolean;
  /**
   * The short vertical line between the point and the chip; default shown. The viewer leaves it out for a chip it joins
   * to the point with a line of its own (#454, a label outside the model); the landing page's stage always has it.
   */
  line?: boolean;
  /** The root: a box of no size at the point, for the host to position. */
  ref?: Ref<HTMLDivElement>;
  chipRef?: Ref<HTMLSpanElement>;
  /** Style of the chip itself (the viewer sets its maximal width and its shift into the canvas). */
  chipStyle?: CSSProperties;
}

/**
 * A callout (#302): the point on the surface, a short vertical line and a dark pill chip at its end – the markup and
 * look shared by the landing page's stage (#295) and the viewer's area callouts. Only the root's own position and the
 * custom properties `--callout`, `--callout-dot` and `--callout-halo` (see the stylesheet) are the host's business.
 * Lives in the design system (`@mish/ui/stage-callout`), not in the viewer: it has no `three` and no scene in it, so
 * the landing page's first load does not pull the viewer in (the gate, stageGate.ts), and remotes get it from the
 * shell's shared `@mish/ui`.
 */
export function StageCallout({
  text,
  side,
  lift,
  visible,
  interactive,
  selected,
  line = true,
  ref,
  chipRef,
  chipStyle,
  className,
  ...rest
}: StageCalloutProps) {
  return (
    <div
      {...rest}
      ref={ref}
      className={[
        styles.callout,
        side === 'left' ? styles.left : styles.right,
        lift === 'up' ? styles.up : styles.down,
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      data-visible={visible ? 'true' : 'false'}
      data-selected={selected || undefined}
    >
      <span className={styles.dot} />
      {line && <span className={styles.line} />}
      <span ref={chipRef} className={styles.chip} style={chipStyle} data-interactive={interactive || undefined}>
        {text}
      </span>
    </div>
  );
}
