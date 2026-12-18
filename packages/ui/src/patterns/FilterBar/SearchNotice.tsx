import styles from './SearchNotice.module.css';

export interface SearchNoticeProps {
  /** e.g. "Dotaz je příliš dlouhý (nejvýš 200 znaků)…" (`useSearchShortenedText`); nothing = an empty region. */
  message?: string | null | undefined;
}

/**
 * zlesak/mish#391, #409: a polite live region under a listing's filter bar that says the search text was shortened
 * (`shortenQuery` of @mish/api-client). Always rendered, also empty, so a screen reader announces the message when it
 * appears (a region created together with its text is often not announced) and the focus stays in the search box.
 * Empty, it is out of the flow and adds no gap to the page.
 */
export function SearchNotice({ message }: SearchNoticeProps) {
  return (
    <div role="status" className={styles.notice}>
      {message ? <p className={styles.text}>{message}</p> : null}
    </div>
  );
}
