// A removed row takes its focused button with it (#385, #437): the keyboard goes to the button of the row now in its
// place (or the one above), else to the button that adds a row, never to <body>.
import { useCallback, useEffect, useRef } from 'react';

/** `at`: where the removed row was. `id`: nothing moves until the list no longer holds it. */
export interface Removed {
  at: number;
  id?: string;
}

/**
 * Returns what marks a removal (`null` takes it back). `idOf` and `buttonId` are functions of the module, not of a
 * render: the focus moves when `rows`, `failed` or `also` change.
 */
export function useListFocus<Row>(
  rows: readonly Row[] | undefined,
  {
    idOf,
    buttonId,
    fallbackId,
    failed = false,
    also,
  }: {
    idOf: (row: Row) => string;
    buttonId: (id: string) => string;
    fallbackId: string;
    /** The list cannot be shown: its rows are gone, so the fallback. */
    failed?: boolean;
    also?: unknown;
  },
): (removed: Removed | null) => void {
  const removedRef = useRef<Removed | null>(null);
  useEffect(() => {
    const removed = removedRef.current;
    if (!removed) return;
    if (!failed && (!rows || rows.some((row) => idOf(row) === removed.id))) return;
    removedRef.current = null;
    const neighbour = failed ? undefined : rows?.[Math.min(removed.at, rows.length - 1)];
    const button = neighbour === undefined ? null : document.getElementById(buttonId(idOf(neighbour)));
    (button && !button.hasAttribute('disabled') ? button : document.getElementById(fallbackId))?.focus();
  }, [rows, failed, also, idOf, buttonId, fallbackId]);
  return useCallback((removed: Removed | null) => {
    removedRef.current = removed;
  }, []);
}
