import { useId, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { uploadGlyph } from '../../internal/glyphs';
import { SvgIcon } from '../../internal/Icon';
import { cx } from '../../internal/cx';
import styles from './DropZone.module.css';

export interface DropZoneProps {
  /** Main line, e.g. "Přetáhněte sem všechny soubory najednou". */
  title?: string;
  /** What may be dropped and what happens with it. */
  description?: string;
  /**
   * Text of the button that opens the file chooser: the keyboard and touch alternative to dragging (WCAG 2.1.1,
   * 2.5.7). Include what is chosen, e.g. "Vybrat soubory", "Přidat texturu".
   */
  buttonLabel: string;
  /** `accept` of the file input, e.g. ".obj,.glb". A hint for the chooser only: the caller checks every file. */
  accept?: string;
  /** Default true. With false, only the first of several dropped files is passed on (the caller may say so). */
  multiple?: boolean;
  isDisabled?: boolean;
  /**
   * Files chosen or dropped (never empty). The zone itself announces nothing: the caller adds the files as `FileRow`s
   * of a `FileList`, whose live region announces each new row's status ("femur.obj: nahrává se").
   */
  onFiles: (files: File[]) => void;
  /** Small variant inside a file group (board "drop-mini"): one line, the button next to the text. */
  compact?: boolean;
}

/**
 * Area for dropping files, with a native button that opens the browser's file chooser (`<input type="file">`), so
 * everything works without dragging. Dropping is a shortcut only; both paths call `onFiles`.
 */
export function DropZone({
  title,
  description,
  buttonLabel,
  accept,
  multiple = true,
  isDisabled = false,
  onFiles,
  compact = false,
}: DropZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // A dialog about the files returns the focus to what had it: a drop leaves it on the page, and so does a click on a
  // button in WebKit.
  const holdFocus = () => buttonRef.current?.focus({ preventScroll: true });
  const [dragging, setDragging] = useState(false);
  const descriptionId = useId();

  const take = (list: FileList | null) => {
    const files = list ? Array.from(list) : [];
    if (files.length) onFiles(multiple ? files : files.slice(0, 1));
  };
  const allow = (event: DragEvent) => {
    if (isDisabled || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDragging(true);
  };

  return (
    <div
      className={cx(styles.zone, compact && styles.compact)}
      data-dragging={dragging || undefined}
      data-disabled={isDisabled || undefined}
      onDragEnter={allow}
      onDragOver={allow}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        if (isDisabled) return;
        event.preventDefault();
        setDragging(false);
        holdFocus();
        take(event.dataTransfer.files);
      }}
    >
      {compact ? null : <SvgIcon className={styles.icon}>{uploadGlyph}</SvgIcon>}
      {title ? <p className={styles.title}>{title}</p> : null}
      {description ? (
        <p id={descriptionId} className={styles.description}>
          {description}
        </p>
      ) : null}
      <button
        ref={buttonRef}
        type="button"
        className={styles.button}
        disabled={isDisabled}
        aria-describedby={description ? descriptionId : undefined}
        onClick={() => {
          holdFocus();
          inputRef.current?.click();
        }}
      >
        {buttonLabel}
      </button>
      <input
        ref={inputRef}
        type="file"
        className={styles.input}
        accept={accept}
        multiple={multiple}
        disabled={isDisabled}
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          take(event.currentTarget.files);
          // The same file can be chosen again after it was removed.
          event.currentTarget.value = '';
        }}
      />
    </div>
  );
}

export type FileGroupTone = 'ok' | 'todo' | 'bad' | 'none';

export interface FileGroupProps {
  /** Group name, e.g. "Model", "Textury", "Oblasti" (a heading). */
  title: string;
  /** What belongs here, e.g. ".obj nebo .glb, právě jeden". */
  hint?: string;
  /** Short state of the group at the right, e.g. "✓ Hotovo", "1 ze 2 textur". The tone is also in the text. */
  status?: { tone: FileGroupTone; label: string };
  /** Heading level inside the page (default 3: under the "Soubory" section). */
  headingLevel?: 2 | 3 | 4;
  /** Marks the group as wrong (e.g. unusable files), with a strong border. */
  invalid?: boolean;
  /** Anchor for links from the check panel ("Přejít na soubor"). */
  id?: string;
  /** Usually a FileList and a compact DropZone. */
  children: ReactNode;
}

/**
 * A group of files of one kind in the upload form (board MNahrani: Model / Textury / Oblasti / Nezařazené). Focusable
 * by script (`tabIndex=-1`), so a check panel link can move the focus to it (`href="#id"` or `onPress` + `focus()`).
 */
export function FileGroup({ title, hint, status, headingLevel = 3, invalid = false, id, children }: FileGroupProps) {
  const headingId = useId();
  const Heading = `h${headingLevel}` as const;
  return (
    // tabIndex -1: a target for "Přejít na soubor" in the check panel (focus moves here), not a Tab stop.
    <section id={id} tabIndex={-1} aria-labelledby={headingId} className={cx(styles.group, invalid && styles.invalid)}>
      <header className={styles.groupHeader}>
        <Heading id={headingId} className={styles.groupTitle}>
          {title}
        </Heading>
        {hint ? <span className={styles.groupHint}>{hint}</span> : null}
        {status ? <span className={cx(styles.tag, styles[status.tone])}>{status.label}</span> : null}
      </header>
      <div className={styles.groupBody}>{children}</div>
    </section>
  );
}
