import {
  createContext,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import hidden from '../../internal/a11y.module.css';
import { pendingGlyph, uploadGlyph } from '../../internal/glyphs';
import { Icon, SvgIcon } from '../../internal/Icon';
import { cx } from '../../internal/cx';
import { Progress, type ProgressProps } from '../../primitives/Progress/Progress';
import styles from './FileList.module.css';

/**
 * State of one file (boards MNahrani, MAntivir, MStavy2):
 * - `uploading`: bytes are being sent (with `progress`),
 * - `checking`: uploaded, the virus check (and other server checks) runs,
 * - `clean`: checked, no virus found,
 * - `blocked`: refused (malware, unusable file); the row has an error,
 * - `unverified`: the check could not run yet (clamd down); retry possible,
 * - `ready`: nothing to say (a local file before upload).
 */
export type FileStatus = 'uploading' | 'checking' | 'clean' | 'blocked' | 'unverified' | 'ready';

const statusIcon: Partial<Record<FileStatus, ReactElement>> = {
  uploading: <SvgIcon className={styles.statusIcon}>{uploadGlyph}</SvgIcon>,
  checking: <SvgIcon className={styles.statusIcon}>{pendingGlyph}</SvgIcon>,
  clean: <Icon name="success" className={styles.statusIcon} />,
  blocked: <Icon name="danger" className={styles.statusIcon} />,
  unverified: <Icon name="warning" className={styles.statusIcon} />,
};

/** How many recent announcements the live region keeps (older ones were read already). */
const KEEP_ANNOUNCEMENTS = 5;

const AnnounceContext = createContext<(name: string, statusLabel: string) => void>(() => {});

export interface FileRowProps {
  /** File name as uploaded. */
  name: string;
  /** Short type shown in the badge, e.g. "OBJ" (the file's extension, not translated). */
  typeLabel: string;
  /** Formatted size, e.g. "24,1 MB" (formatted by the caller with Intl, I18N-007). */
  size: string;
  /**
   * Inside a `FileList`, every change of the status is announced with its `statusLabel` in the list's polite live
   * region, e.g. "femur.obj: bez virů"; a change of the label alone (a percent in it) is not, and files present when
   * the list first renders are not either (an edit form stays silent at page load); files added later are. An `error` is announced at once (role=alert). Messages about the whole form
   * ("Kontrolujeme soubory: 2 z 3 hotovo", clamd down) stay with the page (board MAntivir), e.g. a Notification.
   */
  status?: FileStatus;
  /** Text of the status, e.g. "bez virů", "kontroluje se…" (from the text catalogue). Not shown for `ready`. */
  statusLabel?: string;
  /** Further facts after the size, e.g. "hlavní textura", "14 oblastí". */
  meta?: string;
  /** Upload progress, shown while `uploading`. */
  progress?: Omit<ProgressProps, 'className'>;
  /** The middle column: how the file was classified, a name input, a select of the texture … */
  detail?: ReactNode;
  /** Buttons at the end of the row (Odebrat, Zkusit znovu). Give them names that include the file name. */
  actions?: ReactNode;
  /** What is wrong and how to fix it; announced (role=alert) and marks the row as invalid. */
  error?: string;
  /** More about the `error`, e.g. a list; under it and not part of the announcement, which stays short. */
  errorDetail?: ReactNode;
  /**
   * Anchor of the row (a link from the Kontrola panel, "Přejít na soubor"); with it the row can take the focus
   * programmatically (`tabIndex=-1`), never by Tab.
   */
  id?: string;
  /** The row a link just led to (#241): marked with the focus colour, so the eye finds it among the others. */
  highlighted?: boolean;
}

/** One file of an upload form. */
export function FileRow({
  name,
  typeLabel,
  size,
  status = 'ready',
  statusLabel,
  meta,
  progress,
  detail,
  actions,
  error,
  errorDetail,
  id,
  highlighted = false,
}: FileRowProps) {
  const icon = statusIcon[status];
  const announce = use(AnnounceContext);
  // Announced when the status changes, not when only its text does: a label that carries the percent ("nahrávám
  // 62 %", board MNahrani) must not announce every percent (#44); progress is announced by Progress in 10 % steps.
  const statusLabelRef = useRef(statusLabel);
  useLayoutEffect(() => {
    statusLabelRef.current = statusLabel;
  });
  useEffect(() => {
    const label = statusLabelRef.current;
    if (status !== 'ready' && label) announce(name, label);
  }, [announce, name, status]);
  return (
    <li
      id={id}
      tabIndex={id ? -1 : undefined}
      data-highlighted={highlighted ? '' : undefined}
      className={cx(styles.file, (error || status === 'blocked') && styles.bad, status === 'unverified' && styles.warn)}
      // Busy only while checking (board MAntivir). Not while uploading: the row holds the progress live region, and
      // assistive technologies may ignore changes inside aria-busy, which would silence the 10 % steps (#44).
      aria-busy={status === 'checking' ? true : undefined}
    >
      <span className={styles.type} aria-hidden="true">
        {typeLabel}
      </span>
      <span className={styles.name}>
        <span className={styles.fileName}>{name}</span>
        <span className={styles.facts}>
          {[size, meta].filter(Boolean).join(' · ')}
          {statusLabel && status !== 'ready' ? (
            <>
              {' · '}
              <span className={cx(styles.status, styles[status])}>
                {icon ?? null}
                {statusLabel}
              </span>
            </>
          ) : null}
        </span>
      </span>
      <span className={styles.detail}>{detail}</span>
      <span className={styles.actions}>{actions}</span>
      {status === 'uploading' && progress ? <Progress {...progress} className={styles.progress} /> : null}
      {error ? (
        <p role="alert" className={styles.error}>
          <Icon name="danger" className={styles.statusIcon} />
          {error}
        </p>
      ) : null}
      {errorDetail ? <div className={styles.errorDetail}>{errorDetail}</div> : null}
    </li>
  );
}

export interface FileListProps {
  children: ReactNode;
  /** Accessible name of the list when the context does not give one (e.g. "Soubory modelu"). */
  label?: string;
  /** Narrow layout: the detail column goes under the name (side panels, MStavy2 "compact"). */
  compact?: boolean;
  /** Text announced when a row's status changes. Default: "<file name>: <status label>". */
  announcement?: (name: string, statusLabel: string) => string;
}

/**
 * List of `FileRow`s, with one polite live region (outside the rows, so never under `aria-busy`) that announces
 * every status change of a row: added, uploading, checking, clean, blocked, unverified.
 */
export function FileList({
  children,
  label,
  compact = false,
  announcement = (name, statusLabel) => `${name}: ${statusLabel}`,
}: FileListProps) {
  const [messages, setMessages] = useState<readonly { id: number; text: string }[]>([]);
  // `announcement` is usually an inline arrow; the announcer itself stays stable, so rows do not re-announce.
  const announcementRef = useRef(announcement);
  useLayoutEffect(() => {
    announcementRef.current = announcement;
  });
  // Rows present when the list first renders (an edit form with its files) announce nothing: only later changes and
  // added files are news. Children's effects run before this one, so their first announcements are dropped.
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const announce = useCallback(
    (name: string, statusLabel: string) =>
      mountedRef.current &&
      setMessages((all) => {
        const id = (all.at(-1)?.id ?? 0) + 1;
        return [...all, { id, text: announcementRef.current(name, statusLabel) }].slice(-KEEP_ANNOUNCEMENTS);
      }),
    [],
  );
  return (
    <AnnounceContext value={announce}>
      <ul className={cx(styles.list, compact && styles.compact)} aria-label={label}>
        {children}
      </ul>
      {/* Additions are read (aria-atomic false), so each new message is heard once. */}
      <div role="status" aria-live="polite" aria-atomic="false" className={hidden.visuallyHidden}>
        {messages.map((message) => (
          <p key={message.id}>{message.text}</p>
        ))}
      </div>
    </AnnounceContext>
  );
}
