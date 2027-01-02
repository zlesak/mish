import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { move, rowKey, without } from './draft';
import { rowActionLabel, rowAddLabel, type RowAction, type RowKind } from './findingText';
import { ArrowDown, ArrowUp, Cross } from './icons';
import styles from './Editor.module.css';

export interface RowListProps<T extends { id: string; key?: string }> {
  kind: RowKind;
  items: readonly T[];
  min: number;
  max: number;
  /** Rows can be moved with buttons (the keyboard's alternative to dragging; there is no dragging). */
  movable: boolean;
  onChange: (items: T[]) => void;
  create: () => T;
  /** The row's own controls (text fields, a select); the first text field takes the focus after "add". */
  renderRow: (item: T, index: number) => ReactNode;
  /** A control before the fields: a radio or a check box of the correct answer, a number. */
  lead?: (item: T, index: number) => ReactNode;
  announce: (message: string) => void;
}

type Pending = { row: number } | { move: number; direction: 'up' | 'down' };

const UP: RowAction = 'up';
const DOWN: RowAction = 'down';
const REMOVE: RowAction = 'remove';
const TEXT = 'input[type="text"], input:not([type]), textarea';

/**
 * The rows of a list question (options, ordering items, accepted answers, pairs) with the buttons for adding,
 * removing and moving them: every action keeps the keyboard where the user is (the new row's text field, the next row,
 * the button that moved) and is announced, so working without a mouse never loses the place (risk of M3-8).
 */
export function RowList<T extends { id: string; key?: string }>({
  kind,
  items,
  min,
  max,
  movable,
  onChange,
  create,
  renderRow,
  lead,
  announce,
}: RowListProps<T>) {
  const { t } = useTranslation('quiz-editor');
  const listRef = useRef<HTMLUListElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const addButton = () => containerRef.current?.querySelector<HTMLElement>('[data-add-row]');
  const pendingRef = useRef<Pending | null>(null);

  useEffect(() => {
    const todo = pendingRef.current;
    pendingRef.current = null;
    if (!todo || !listRef.current) return;
    const rows = [...listRef.current.children] as HTMLElement[];
    if ('row' in todo) {
      const row = rows[Math.min(todo.row, rows.length - 1)];
      const field = row?.querySelector<HTMLElement>(TEXT);
      if (field) field.focus();
      else addButton()?.focus();
      return;
    }
    const row = rows[todo.move];
    const wanted = row?.querySelector<HTMLButtonElement>(`[data-move="${todo.direction}"]`);
    const other = row?.querySelector<HTMLButtonElement>(`[data-move="${todo.direction === 'up' ? 'down' : 'up'}"]`);
    // The button that moved the row is disabled at the end of the list: the other one takes the focus, not <body>.
    (wanted && !wanted.disabled ? wanted : other)?.focus();
  });

  const swap = (from: number, to: number) => {
    pendingRef.current = { move: to, direction: to < from ? 'up' : 'down' };
    onChange(move(items, from, to));
    announce(t('announce.rowMoved', { n: to + 1, total: items.length }));
  };

  const label = (action: RowAction, n: number) => rowActionLabel(t, action, kind, n);
  return (
    <div ref={containerRef}>
      <ul ref={listRef} className={styles.rows}>
        {items.map((item, index) => (
          <li key={rowKey(item)} className={styles.row}>
            <div className={styles.rowLead}>{lead?.(item, index)}</div>
            <div>{renderRow(item, index)}</div>
            <div className={styles.rowActions}>
              {movable ? (
                <>
                  <Button
                    variant="icon"
                    data-move="up"
                    aria-label={label(UP, index + 1)}
                    isDisabled={index === 0}
                    onPress={() => swap(index, index - 1)}
                  >
                    <ArrowUp />
                  </Button>
                  <Button
                    variant="icon"
                    data-move="down"
                    aria-label={label(DOWN, index + 1)}
                    isDisabled={index === items.length - 1}
                    onPress={() => swap(index, index + 1)}
                  >
                    <ArrowDown />
                  </Button>
                </>
              ) : null}
              <Button
                variant="icon"
                aria-label={label(REMOVE, index + 1)}
                isDisabled={items.length <= min}
                onPress={() => {
                  pendingRef.current = { row: index };
                  onChange(without(items, index));
                  announce(t('announce.rowRemoved'));
                }}
              >
                <Cross />
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <div>
        <Button
          data-add-row
          variant="quiet"
          isDisabled={items.length >= max}
          onPress={() => {
            pendingRef.current = { row: items.length };
            onChange([...items, create()]);
            announce(t('announce.rowAdded'));
          }}
        >
          {rowAddLabel(t, kind)}
        </Button>
      </div>
    </div>
  );
}
