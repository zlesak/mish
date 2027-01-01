// The list of a page with a filter bar and its states: error with a retry, loading, a page past the end, empty, and the
// rows with the range and the page links. Texts, empty states and rows come from the page.
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Button } from '@mish/ui/button';
import { EmptyState } from '@mish/ui/empty-state';
import { Notification, usePageRetryFocus } from '@mish/ui/notification';
import { Pagination, type PaginationLabels } from '@mish/ui/pagination';
import { Skeleton, type SkeletonProps } from '@mish/ui/skeleton';
import styles from './ListingBody.module.css';

export interface ListingBodyProps {
  query: {
    data: { total: number; elements: readonly unknown[] } | undefined;
    error: unknown;
    isError: boolean;
    isPending: boolean;
    refetch: () => PromiseLike<{ isError: boolean }>;
  };
  page: number;
  pageSize: number;
  pageHref: (page: number) => string;
  error: { title: string; retry: string; message: (error: unknown) => string };
  loading: SkeletonProps;
  /** Says that there are items, only not on this page. Without it such a page shows `empty`. */
  pastEnd?: { title: string; text: string; link: (lastPage: number) => string };
  empty: ReactNode;
  /** Shown in place of everything else, e.g. for a filter that can no longer be used. */
  instead?: ReactNode;
  /** The line "1–20 z 45" under the rows; without it only the page links are there. */
  range?: (range: { from: number; to: number; total: number }) => string;
  pagination: PaginationLabels;
  /** The list of the rows. */
  children: ReactNode;
}

export function ListingBody(props: ListingBodyProps) {
  const { query, page, pageSize, pageHref, error, pastEnd } = props;
  // #443: the h1 names the listing: after a pressed "Zkusit znovu" that brought the data, the keyboard goes there (one
  // that failed again: to the new button), not to <body>.
  const retryFocus = usePageRetryFocus(query.data !== undefined, query.isError && !query.data);
  const total = query.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  if (props.instead) return props.instead;
  if (query.isError && !query.data)
    return (
      <Notification
        tone="danger"
        title={error.title}
        action={
          <Button
            variant="secondary"
            id={retryFocus.retryId}
            onPress={(event) => retryFocus.arm(event.target, query.refetch())}
          >
            {error.retry}
          </Button>
        }
      >
        {error.message(query.error)}
      </Notification>
    );
  if (query.isPending) return <Skeleton {...props.loading} />;
  if (!query.data?.elements?.length) {
    // A page past the end (an old shared link, items deleted meanwhile): the way back is the last page, same filters.
    if (pastEnd && total > 0)
      return (
        <EmptyState
          kind="no-match"
          title={pastEnd.title}
          description={pastEnd.text}
          action={<Link to={pageHref(pageCount)}>{pastEnd.link(pageCount)}</Link>}
        />
      );
    return props.empty;
  }
  const links =
    pageCount > 1 ? (
      <Pagination page={page} pageCount={pageCount} hrefForPage={pageHref} labels={props.pagination} />
    ) : null;
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  return (
    <>
      {props.children}
      {props.range ? (
        <div className={styles.pager}>
          <p className={styles.range}>{props.range({ from, to: Math.min(total, page * pageSize), total })}</p>
          {links}
        </div>
      ) : (
        links
      )}
    </>
  );
}
