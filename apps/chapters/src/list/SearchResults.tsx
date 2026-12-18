// PV-11 (#53): "Hledat v obsahu" in the chapters listing. A lazy chunk of its own (the listing mounts it with one line),
// so neither the listing nor the remote entry carries it. On, it shows searchChapters' hits with their snippets per
// subchapter; each snippet links into the reader at its subchapter with the query (`?subchapter=…&q=…`), where
// the reader's in-chapter search highlights it. Highlights are offsets drawn as <mark> elements by React: the snippet
// is never parsed as markup (SRC-023, S8).
import { Fragment, useId, useRef, useState } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { MAX_CONTENT_QUERY, shortenQuery } from '@mish/api-client';
import { useSearchChapters, type ChapterSearchHit, type SearchSnippet } from '@mish/api-client/search';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { EmptyState } from '@mish/ui/empty-state';
import { SearchNotice, useSearchShortenedText } from '@mish/ui/filter-bar';
import { Notification, useRetryFocus } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { useProblemText } from '../common/problem';
import { CONTENT_SEARCH_PARAM, hrefs, SEARCH_PARAM } from '../routes';
import listStyles from './ChapterList.module.css';

/** SRC-025: hits per search (the API's default and maximum). */
export const SEARCH_LIMIT = 50;

export interface SnippetPiece {
  /** Offset of the piece in the snippet's text (its key). */
  start: number;
  text: string;
  mark: boolean;
}

/**
 * A snippet's text cut at its highlights (UTF-16 offsets, SRC-023). The API sends them sorted and apart; anything else
 * (an overlap, a fraction, a range outside the text) is dropped rather than trusted.
 */
export function snippetPieces(text: string, highlights: readonly { start: number; length: number }[]): SnippetPiece[] {
  const pieces: SnippetPiece[] = [];
  let at = 0;
  const sorted = [...highlights].sort((a, b) => a.start - b.start);
  for (const { start, length } of sorted) {
    const end = start + length;
    if (!Number.isInteger(start) || !Number.isInteger(length) || start < at || length < 1 || end > text.length)
      continue;
    if (start > at) pieces.push({ start: at, text: text.slice(at, start), mark: false });
    pieces.push({ start, text: text.slice(start, end), mark: true });
    at = end;
  }
  if (at < text.length) pieces.push({ start: at, text: text.slice(at), mark: false });
  return pieces;
}

/** The reader at the snippet's subchapter, with the query for its in-chapter search. */
function snippetHref(basePath: string, chapterId: string, snippet: SearchSnippet, query: string): string {
  const href = hrefs.detail(basePath, chapterId, snippet.subchapterId);
  return `${href}${href.includes('?') ? '&' : '?'}${new URLSearchParams({ [SEARCH_PARAM]: query }).toString()}`;
}

export interface SearchResultsProps {
  basePath: string;
  /** The listing's search text (`?q=`, already debounced by the filter bar). */
  query: string;
}

/** The "Hledat v obsahu" switch and, while it is on, the results in place of the listing's rows. */
export default function SearchResults({ basePath, query }: SearchResultsProps) {
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  const [params, setParams] = useSearchParams();
  const on = params.get(CONTENT_SEARCH_PARAM) === '1';
  // #391: within search.yaml `q` maxLength, cut after a whole word; the results say when it was shortened.
  const { text: q, shortened } = shortenQuery(query, MAX_CONTENT_QUERY);
  const shortenedText = useSearchShortenedText();
  const search = useSearchChapters(
    { q, limit: SEARCH_LIMIT },
    { query: { enabled: on && q !== '', placeholderData: keepPreviousData } },
  );
  const titleId = useId();
  // #443: after a pressed "Zkusit znovu" that brought the results, the keyboard goes to their heading (one that failed
  // again: to the new button), not to <body>.
  const titleRef = useRef<HTMLHeadingElement>(null);
  const retryFocus = useRetryFocus(search.data !== undefined, search.isError && !search.data, titleRef);
  const toggleId = useId();

  // PR #348: the switch shows a click at once. react-router renders a new URL in a transition, later than the event,
  // and a checkbox controlled by the URL alone is put back by React to the old value until then (on a slow render
  // the click looked lost). `shown` is set in the event; a change of the URL itself (Back, a link) resets it.
  const [shown, setShown] = useState({ on, checked: on });
  if (shown.on !== on) setShown({ on, checked: on });

  const setOn = (checked: boolean) => {
    setShown({ on, checked });
    const next = new URLSearchParams(params);
    if (checked) next.set(CONTENT_SEARCH_PARAM, '1');
    else next.delete(CONTENT_SEARCH_PARAM);
    setParams(next);
  };

  // A native checkbox drawn like @mish/ui's Checkbox: that one is a shared module, and one more shared module costs
  // the remote entry a consume record its budget cannot spare (nfr.md, PV-11).
  const toggle = (
    <div className={listStyles.searchToggle}>
      <input
        id={toggleId}
        type="checkbox"
        className={listStyles.searchToggleInput}
        checked={shown.on === on ? shown.checked : on}
        aria-describedby={`${toggleId}-hint`}
        onChange={(event) => setOn(event.currentTarget.checked)}
      />
      <label htmlFor={toggleId} className={listStyles.searchToggleLabel}>
        {t('contentSearch.toggle')}
      </label>
      <p id={`${toggleId}-hint`} className={listStyles.searchToggleHint}>
        {t('contentSearch.toggleHint')}
      </p>
    </div>
  );
  // #391: a polite live region rendered whether the switch is on or off, always the same element, so the notice is
  // announced also when the switch is turned on with a query that is already too long.
  const notice = <SearchNotice message={on && shortened ? shortenedText(MAX_CONTENT_QUERY) : null} />;
  if (!on)
    return (
      <>
        {toggle}
        {notice}
      </>
    );

  let body;
  if (q === '') body = <p className={listStyles.searchHint}>{t('contentSearch.emptyQuery')}</p>;
  else if (search.isError && !search.data) {
    body = (
      <Notification
        tone="danger"
        title={t('contentSearch.error')}
        action={
          <Button
            variant="secondary"
            id={retryFocus.retryId}
            onPress={(event) => retryFocus.arm(event.target, search.refetch())}
          >
            {t('common.retry')}
          </Button>
        }
      >
        {problemText(search.error)}
      </Notification>
    );
  } else if (search.isPending) body = <Skeleton label={t('contentSearch.loading')} rows={3} variant="row" />;
  else if (search.data.length === 0)
    body = (
      <EmptyState kind="no-match" title={t('contentSearch.none.title')} description={t('contentSearch.none.text')} />
    );
  else {
    const hits = search.data;
    body = (
      <>
        <p className={listStyles.searchCount} role="status">
          {t('contentSearch.count', { count: hits.length, query: q })}
        </p>
        <ul className={listStyles.searchHits} aria-busy={search.isFetching}>
          {hits.map((hit) => (
            <Hit key={hit.id} hit={hit} basePath={basePath} query={q} />
          ))}
        </ul>
        {hits.length >= SEARCH_LIMIT ? (
          <p className={listStyles.searchHint}>{t('contentSearch.limited', { limit: SEARCH_LIMIT })}</p>
        ) : null}
      </>
    );
  }

  return (
    <>
      {toggle}
      {notice}
      <section className={listStyles.searchResults} aria-labelledby={titleId}>
        <h2 id={titleId} ref={titleRef} tabIndex={-1} className={listStyles.searchTitle}>
          {t('contentSearch.title')}
        </h2>
        {body}
      </section>
    </>
  );
}

function Hit({ hit, basePath, query }: { hit: ChapterSearchHit; basePath: string; query: string }) {
  const { t } = useTranslation('chapters');
  // Name and snippets are the teacher's plain text: rendered as text, never as markup.
  const name = hit.name ?? t('common.unnamed');
  const id = hit.id ?? '';
  const snippets = hit.snippets ?? [];
  return (
    <li className={listStyles.searchHit}>
      <h3 className={listStyles.searchName}>
        <Link to={hrefs.detail(basePath, id)}>{name}</Link>
      </h3>
      {snippets.length === 0 ? (
        <p className={listStyles.searchHint}>{t('contentSearch.nameOnly')}</p>
      ) : (
        <ul className={listStyles.searchSnippets} aria-label={t('contentSearch.snippets', { name })}>
          {snippets.map((snippet) => (
            // One snippet per part: the subchapter id (or none, the text before the first one) is unique in a hit.
            <li key={snippet.subchapterId ?? ''}>
              <Link className={listStyles.searchSnippet} to={snippetHref(basePath, id, snippet, query)}>
                {snippetPieces(snippet.text, snippet.highlights).map((piece) =>
                  piece.mark ? (
                    <mark key={piece.start}>{piece.text}</mark>
                  ) : (
                    <Fragment key={piece.start}>{piece.text}</Fragment>
                  ),
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
