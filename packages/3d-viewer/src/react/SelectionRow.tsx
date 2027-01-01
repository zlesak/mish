import { useCallback, useLayoutEffect, useRef, type Ref } from 'react';
import { Crosshair, X } from 'lucide-react';
import { useTranslation } from '@mish/i18n';
import { IconButton } from './ViewerControls';
import styles from './SpecimenPanel.module.css';

export interface SelectionRowProps {
  /** "Vybraná oblast: …"; `null` = nothing selected. */
  text: string | null;
  /** Colour of the selected area. */
  color?: string | undefined;
  /** Its texture, where the same click can mean areas of different textures (a chapter). Names mode only. */
  textureName?: string | undefined;
  /** A click on a colour that is no area, or why the selection is not drawn. */
  note?: string | null;
  /** The chosen area is not drawn: `text` says so, and a style that keeps the row small still shows it. */
  failed?: boolean;
  /** "Zaměřit oblast"; absent = nothing to fly to. */
  onFocusArea?: (() => void) | undefined;
  /** "Zrušit výběr oblasti"; absent = the selection cannot be cleared here (a quiz). */
  onClear?: (() => void) | undefined;
  /** A button of the row went away with the focus on it (the host dropped the selection, #476). */
  onFocusLost?: () => void;
  ref?: Ref<HTMLDivElement>;
}

/**
 * The row of the selection (#668): what is selected, with "Zaměřit oblast" and "Zrušit výběr oblasti", inside the scene
 * so it is there in full screen too. Its text is the one announcement of a change: the live region stays mounted, and
 * with nothing to say the row takes no room.
 */
export function SelectionRow({
  text,
  color,
  textureName,
  note,
  failed,
  onFocusArea,
  onClear,
  onFocusLost,
  ref,
}: SelectionRowProps) {
  const { t } = useTranslation('viewer');
  /** The ref's cleanup runs while the button is still in the document: a focus it had moves on after the commit. */
  const lostRef = useRef(false);
  const keepFocus = useCallback((holder: HTMLSpanElement | null) => {
    if (!holder) return undefined;
    return () => {
      if (holder.contains(document.activeElement)) lostRef.current = true;
    };
  }, []);
  useLayoutEffect(() => {
    if (!lostRef.current) return;
    lostRef.current = false;
    if (!document.activeElement || document.activeElement === document.body) onFocusLost?.();
  });
  const empty = !text && !note;
  return (
    <div
      ref={ref}
      className={styles.row}
      data-testid="selection-row"
      data-selection-row=""
      data-empty={empty || undefined}
      data-failed={failed || undefined}
      data-callout-obstacle={empty ? undefined : ''}
      tabIndex={-1}
      // It takes the focus on a phone: named, so that is not read as a nameless block (its text is the live region).
      // Always the same, or the first announcement could be lost with the element it lies in.
      role="group"
      aria-label={t('panel.selection')}
    >
      {text && color ? <span className={styles.swatch} style={{ backgroundColor: color }} aria-hidden="true" /> : null}
      <p className={styles.rowText} role="status">
        {text ? <span>{text}</span> : null}
        {text && textureName ? <span className={styles.rowTexture}> {textureName}</span> : null}
        {note ? <span className={styles.rowNote}> {note}</span> : null}
      </p>
      {/* One block at the end of the row, so the two never wrap apart (320 px). */}
      <div className={styles.rowButtons} data-row-buttons="">
        {text && onFocusArea ? (
          <span ref={keepFocus} className={styles.rowButton}>
            <IconButton variant="quiet" label={t('controls.focusArea')} shortcut="focusArea" onPress={onFocusArea}>
              <Crosshair className={styles.glyph} strokeWidth={1.75} aria-hidden="true" focusable="false" />
            </IconButton>
          </span>
        ) : null}
        {text && onClear ? (
          <span ref={keepFocus} className={styles.rowButton}>
            <IconButton variant="quiet" label={t('areas.clear')} onPress={onClear}>
              <X className={styles.glyph} strokeWidth={1.75} aria-hidden="true" focusable="false" />
            </IconButton>
          </span>
        ) : null}
      </div>
    </div>
  );
}
