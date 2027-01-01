import type { PointerEvent } from 'react';
import styles from './DragHandle.module.css';

/** The grip of an item that can be dragged. For a pointer only: hidden from assistive technology, no stop of Tab. */
export function DragHandle({ onPointerDown }: { onPointerDown: (event: PointerEvent<HTMLElement>) => void }) {
  return (
    <span className={styles.handle} aria-hidden="true" data-drag-handle onPointerDown={onPointerDown}>
      <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" focusable="false">
        {[5, 12, 19].map((y) => (
          <path key={y} d={`M7 ${y}h.01M17 ${y}h.01`} stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
        ))}
      </svg>
    </span>
  );
}
