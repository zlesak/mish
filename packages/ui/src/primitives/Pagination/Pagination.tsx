import type { ReactNode } from 'react';
import { Button as AriaButton, Link } from 'react-aria-components';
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

/** Pagination: a named `nav`, current page marked with `aria-current="page"`, targets 44 px. */
export function Pagination({ page, pageCount, labels, hrefForPage, onPageChange }: PaginationProps) {
  if (pageCount <= 1) return null;
  const items = paginationRange(page, pageCount);

  const control = (target: number, name: string, content: ReactNode, extra: { current?: boolean } = {}) => {
    const disabled = target < 1 || target > pageCount;
    const className = cx(styles.item, extra.current && styles.current);
    const common = {
      'aria-label': name,
      'aria-current': extra.current ? ('page' as const) : undefined,
      className,
    };
    if (hrefForPage && !disabled && !extra.current) {
      return (
        <Link {...common} href={hrefForPage(target)} onPress={() => onPageChange?.(target)}>
          {content}
        </Link>
      );
    }
    return (
      <AriaButton {...common} isDisabled={disabled} onPress={extra.current ? undefined : () => onPageChange?.(target)}>
        {content}
      </AriaButton>
    );
  };

  return (
    <nav aria-label={labels.navigation} className={styles.pagination}>
      <ul className={styles.list}>
        <li>
          {control(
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
              {control(item.page, labels.page(item.page), item.page, { current: item.page === page })}
            </li>
          ),
        )}
        <li>{control(page + 1, labels.next, <span className={cx(styles.arrow, styles.next)} aria-hidden="true" />)}</li>
      </ul>
    </nav>
  );
}
