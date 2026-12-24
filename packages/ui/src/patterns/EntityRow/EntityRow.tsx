import type { ReactElement, ReactNode } from 'react';
import styles from './EntityRow.module.css';

export interface EntityListProps {
  /** The `EntityRow`s. */
  children: ReactNode;
  /** The rows are being replaced (`aria-busy`). */
  busy?: boolean;
  /** Target of a step of the guided tour. */
  'data-tour'?: string;
  /** Accessible name of the list, where the page's heading does not say it. */
  'aria-label'?: string;
}

/** The list the rows of a listing stand in. */
export function EntityList({ children, busy, 'data-tour': tour, 'aria-label': label }: EntityListProps) {
  return (
    <ul className={styles.rows} aria-busy={busy} aria-label={label} data-tour={tour}>
      {children}
    </ul>
  );
}

export interface EntityMeta {
  /** Left out for a value that says what it is by itself ("2 chapters"); then none of the row's items has one. */
  label?: string;
  value: ReactNode;
}

export interface EntityRowProps {
  /** The name of the item, usually a link to it: the content of the row's heading. */
  title: ReactNode;
  /** 3 in a list that stands under an `h2` of its own (#666); otherwise the row's heading is an `h2`. */
  titleLevel?: 2 | 3;
  /** `StatusBadge`s (with a `key`) at the end of the title's line; a `null` is left out. */
  badges?: readonly (ReactElement | null)[];
  /** Plain text under the title. */
  description?: ReactNode;
  /** The description takes at most two lines on screen; print shows it whole. */
  clampDescription?: boolean;
  /** "Label value" pairs, or values alone, in one wrapping line; a `null` is left out. */
  meta: readonly (EntityMeta | null)[];
  /**
   * A picture of the item (an `img` with its own `alt`), before the text. It lies on `model-image-bg`, so a picture
   * with a transparent background suits both modes. Without it the row has no empty place.
   */
  picture?: ReactNode;
  /** A control for the item (a link to edit it), at the end of the row; under the text where there is no room. */
  action?: ReactNode;
}

/** One item of a listing (models, chapters, quizzes, courses; #659). */
export function EntityRow({
  title,
  titleLevel = 2,
  badges,
  description,
  clampDescription = false,
  meta,
  picture,
  action,
}: EntityRowProps) {
  const Heading = titleLevel === 3 ? 'h3' : 'h2';
  const shown = badges?.filter((badge) => badge !== null);
  const details = meta.filter((item) => item !== null);
  return (
    <li className={styles.row}>
      {picture ? <div className={styles.picture}>{picture}</div> : null}
      <div className={styles.main}>
        <div className={styles.titleRow}>
          <Heading className={styles.title}>{title}</Heading>
          {shown?.length ? <div className={styles.badges}>{shown}</div> : null}
        </div>
        {description ? (
          <p className={styles.description} data-clamp={clampDescription ? '' : undefined}>
            {description}
          </p>
        ) : null}
        {details.every((item) => item.label === undefined) && details.length > 0 ? (
          <ul className={styles.meta}>
            {details.map((item, index) => (
              // The values are fixed texts of one item that never reorder.
              // eslint-disable-next-line @eslint-react/no-array-index-key
              <li key={index}>{item.value}</li>
            ))}
          </ul>
        ) : (
          <dl className={styles.meta}>
            {details.map((item) => (
              <div key={item.label}>
                <dt>{item.label}</dt>
                <dd>{item.value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      {action ? <div className={styles.action}>{action}</div> : null}
    </li>
  );
}
