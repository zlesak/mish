import type { HTMLAttributes, Ref } from 'react';
import styles from './ScrollRegion.module.css';

/** The box's name: the caption of the table it wraps (`aria-labelledby`, preferred) or a text of its own. */
type Name = { 'aria-labelledby': string; 'aria-label'?: never } | { 'aria-label': string; 'aria-labelledby'?: never };

export type ScrollRegionProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  'role' | 'tabIndex' | 'aria-label' | 'aria-labelledby'
> &
  Name & { ref?: Ref<HTMLDivElement> };

/**
 * A box that scrolls sideways what is wider than the screen – a table at 320 px (WCAG 1.4.10: the box scrolls, not the
 * page) – and that the keyboard reaches (#320, WCAG 2.1.1, axe `scrollable-region-focusable`): once it has the focus,
 * the arrow keys scroll it. It is in the tab order always, not only while it overflows, like the profile's tables
 * (MyStudy, LearningData): the same page then has the same tab stops at every width, and the pre-rendered markup needs
 * no measuring. A tab stop needs a name and a role, so it is a named region; the ring is the design system's focus ring.
 */
export function ScrollRegion({ className, ref, ...rest }: ScrollRegionProps) {
  return (
    <div
      {...rest}
      ref={ref}
      role="region"
      tabIndex={0}
      className={className ? `${styles.scroll} ${className}` : styles.scroll}
    />
  );
}
