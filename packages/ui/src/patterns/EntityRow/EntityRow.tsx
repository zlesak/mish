import type { ReactElement, ReactNode } from 'react';
import styles from './EntityRow.module.css';

export interface EntityListProps {
  /** The `EntityRow`s. */
  children: ReactNode;
  /** The rows are being replaced (`aria-busy`). */
  busy?: boolean;
  /** Target of a step of the guided tour. */
  'data-tour'?: string;
}

/** The list the rows of a listing stand in. */
export function EntityList({ children, busy, 'data-tour': tour }: EntityListProps) {
  return (
    <ul className={styles.rows} aria-busy={busy} data-tour={tour}>
      {children}
    </ul>
  );
}

export interface EntityMeta {
  label: string;
  value: ReactNode;
}

export interface EntityRowProps {
  /** The name of the item, usually a link to it: the content of the row's `h2`. */
  title: ReactNode;
  /** `StatusBadge`s (with a `key`) at the end of the title's line; a `null` is left out. */
  badges?: readonly (ReactElement | null)[];
  /** Plain text under the title. */
  description?: ReactNode;
  /** "Label value" pairs in one wrapping line; a `null` is left out. */
  meta: readonly (EntityMeta | null)[];
  /**
   * A picture of the item (an `img` with its own `alt`), before the text. It lies on `model-image-bg`, so a picture
   * with a transparent background suits both modes. Without it the row has no empty place.
   */
  picture?: ReactNode;
}

/** One item of a listing (models, chapters, quizzes; #659). */
export function EntityRow({ title, badges, description, meta, picture }: EntityRowProps) {
  const shown = badges?.filter((badge) => badge !== null);
  return (
    <li className={styles.row}>
      {picture ? <div className={styles.picture}>{picture}</div> : null}
      <div className={styles.main}>
        <div className={styles.titleRow}>
          <h2 className={styles.title}>{title}</h2>
          {shown?.length ? <div className={styles.badges}>{shown}</div> : null}
        </div>
        {description ? <p className={styles.description}>{description}</p> : null}
        <dl className={styles.meta}>
          {meta.map((item) =>
            item ? (
              <div key={item.label}>
                <dt>{item.label}</dt>
                <dd>{item.value}</dd>
              </div>
            ) : null,
          )}
        </dl>
      </div>
    </li>
  );
}
