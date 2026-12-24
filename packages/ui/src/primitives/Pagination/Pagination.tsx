import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Button as AriaButton, type PressEvent } from 'react-aria-components';
import { cx } from '../../internal/cx';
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
 * The pressed control may be gone with the new page: an arrow is disabled at either end, and a link becomes a button.
 * The keyboard then stays in the pagination (#756): on the same control, or on the other arrow when this one is
 * disabled. Only a control that had the focus when pressed, and only while the focus is nowhere else.
 */
function useKeptFocus(navRef: { readonly current: HTMLElement | null }, page: number) {
  const pressedRef = useRef<{ id: string; element: Element } | null>(null);
  useLayoutEffect(() => {
    const pressed = pressedRef.current;
    pressedRef.current = null;
    const focused = document.activeElement;
    if (!pressed || (focused && focused !== document.body && focused !== pressed.element)) return;
    const find = (id: string) => navRef.current?.querySelector<HTMLElement>(`[data-control="${id}"]:not(:disabled)`);
    const other = pressed.id === ARROW.next ? ARROW.previous : ARROW.next;
    (find(pressed.id) ?? find(other))?.focus({ preventScroll: true });
  }, [navRef, page]);
  return (id: string, element: Element) => {
    if (element === document.activeElement) pressedRef.current = { id, element };
  };
}

/** The arrows' `data-control`, beside the page numbers. */
const ARROW = { previous: 'previous', next: 'next' } as const;

/** Pagination: a named `nav`, current page marked with `aria-current="page"`, targets 44 px. */
export function Pagination({ page, pageCount, labels, hrefForPage, onPageChange }: PaginationProps) {
  const navRef = useRef<HTMLElement>(null);
  const keepFocus = useKeptFocus(navRef, page);
  if (pageCount <= 1) return null;
  const items = paginationRange(page, pageCount);

  const control = (id: string, target: number, name: string, content: ReactNode, extra: { current?: boolean } = {}) => {
    const disabled = target < 1 || target > pageCount;
    const className = cx(styles.item, extra.current && styles.current);
    const common = {
      'aria-label': name,
      'aria-current': extra.current ? ('page' as const) : undefined,
      className,
      'data-control': id,
    };
    if (hrefForPage && !disabled && !extra.current) {
      // A plain link, as the header's: the app's router takes the click. React Aria's Link would stop it, and the
      // browser would load the page anew (#756).
      return (
        <a
          {...common}
          href={hrefForPage(target)}
          onClick={(event) => {
            keepFocus(id, event.currentTarget);
            onPageChange?.(target);
          }}
        >
          {content}
        </a>
      );
    }
    const press = {
      onPressStart: (event: PressEvent) => keepFocus(id, event.target),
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
            ARROW.previous,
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
              {control(String(item.page), item.page, labels.page(item.page), item.page, {
                current: item.page === page,
              })}
            </li>
          ),
        )}
        <li>
          {control(
            ARROW.next,
            page + 1,
            labels.next,
            <span className={cx(styles.arrow, styles.next)} aria-hidden="true" />,
          )}
        </li>
      </ul>
    </nav>
  );
}
