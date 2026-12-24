import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Button as AriaButton, type PressEvent } from 'react-aria-components';
import { cx } from '../../internal/cx';
import { PAGE_TITLE_ID } from '../../patterns/Page/ids';
import { paginationRange } from './paginationRange';
import styles from './Pagination.module.css';

export interface PaginationLabels {
  /** Name of the navigation landmark, e.g. "Stránkování". */
  navigation: string;
  previous: string;
  next: string;
  /** Accessible name of a page item, e.g. (3) => "Strana 3". */
  page: (page: number) => string;
}

export interface PaginationProps {
  /** Current page, 1-based. */
  page: number;
  pageCount: number;
  labels: PaginationLabels;
  /** Page as a link (state in the URL, DS-02). Preferred: works with Back and a shared link. */
  hrefForPage?: (page: number) => string;
  /** Called on press of a page button (when there is no `hrefForPage`) and of a link. */
  onPageChange?: (page: number) => void;
}

/**
 * After a press here that changed the page (#756):
 * - the new page starts where the list does: the page's h1 is brought under the header, at once (no motion). Back and
 *   Forward press nothing, and restore the position as elsewhere.
 * - the keyboard is never left out of sight. If that scrolled, the focus goes to the h1, which is read, and Tab goes on
 *   into the list. If nothing moved, it stays in the pagination: on the same control, or on the other arrow when this
 *   one is now disabled (a link also becomes a button). Only for a control that had the focus when pressed, or one the
 *   press disabled (#764: a mouse reaches it before the focus does).
 */
function usePageChange(navRef: { readonly current: HTMLElement | null }, page: number) {
  const pressedRef = useRef<{ id: number; element: Element; had: boolean } | null>(null);
  useLayoutEffect(() => {
    const pressed = pressedRef.current;
    pressedRef.current = null;
    if (!pressed) return;
    const heading = document.getElementById(PAGE_TITLE_ID);
    const before = scrollY;
    // `nearest`: a heading in view moves nothing; one above it comes to the top, clear of the sticky header
    // (the root's scroll-padding).
    heading?.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
    const focused = document.activeElement;
    const { element } = pressed;
    if (!(pressed.had || element.matches(':disabled')) || (focused !== document.body && focused !== element)) return;
    // The heading when it was scrolled to; else the same control, and when that is now disabled, it was an arrow, and
    // the one enabled end is the other arrow.
    const nav = navRef.current;
    const target =
      heading && scrollY !== before
        ? heading
        : (nav?.querySelector<HTMLElement>(`[data-n="${pressed.id}"]:not(:disabled)`) ??
          nav?.querySelector<HTMLElement>('li:is(:first-child,:last-child)>:not(:disabled)'));
    target?.focus({ preventScroll: true });
  }, [navRef, page]);
  return (id: number, element: Element) => {
    pressedRef.current = { id, element, had: element === document.activeElement };
  };
}

/** Pagination: a named `nav`, current page marked with `aria-current="page"`, targets 44 px. */
export function Pagination({ page, pageCount, labels, hrefForPage, onPageChange }: PaginationProps) {
  const navRef = useRef<HTMLElement>(null);
  const pressed = usePageChange(navRef, page);
  if (pageCount <= 1) return null;
  const items = paginationRange(page, pageCount);

  const control = (id: number, target: number, name: string, content: ReactNode, extra: { current?: boolean } = {}) => {
    const disabled = target < 1 || target > pageCount;
    const className = cx(styles.item, extra.current && styles.current);
    const common = {
      'aria-label': name,
      'aria-current': extra.current ? ('page' as const) : undefined,
      className,
      'data-n': id,
    };
    if (hrefForPage && !disabled && !extra.current) {
      // A plain link, as the header's: the app's router takes the click. React Aria's Link would stop it, and the
      // browser would load the page anew (#756).
      return (
        <a
          {...common}
          href={hrefForPage(target)}
          onClick={(event) => {
            // A modified click opens the page elsewhere: nothing changes here (another button makes no click).
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            pressed(id, event.currentTarget);
            onPageChange?.(target);
          }}
        >
          {content}
        </a>
      );
    }
    const press = {
      onPressStart: (event: PressEvent) => pressed(id, event.target),
      onPress: () => onPageChange?.(target),
    };
    return (
      <AriaButton {...common} isDisabled={disabled} {...(extra.current ? {} : press)}>
        {content}
      </AriaButton>
    );
  };

  return (
    <nav ref={navRef} aria-label={labels.navigation} className={styles.pagination}>
      <ul className={styles.list}>
        <li>
          {control(
            0,
            page - 1,
            labels.previous,
            <span className={cx(styles.arrow, styles.previous)} aria-hidden="true" />,
          )}
        </li>
        {items.map((item) =>
          item.type === 'gap' ? (
            <li key={item.key} className={styles.gap} aria-hidden="true">
              …
            </li>
          ) : (
            <li key={item.page}>
              {control(item.page, item.page, labels.page(item.page), item.page, {
                current: item.page === page,
              })}
            </li>
          ),
        )}
        <li>
          {control(-1, page + 1, labels.next, <span className={cx(styles.arrow, styles.next)} aria-hidden="true" />)}
        </li>
      </ul>
    </nav>
  );
}
