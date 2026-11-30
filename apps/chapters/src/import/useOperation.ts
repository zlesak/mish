import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { followOperation } from '@mish/api-client';
import type { Operation } from '@mish/api-client/operations';

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

/**
 * The live state of an asynchronous operation (SSE `followOperation`, W7): here `chapter-import-moodle`. Starts from
 * the operation the import request returned; stops at a terminal state, when `onFinished` gets it.
 */
export function useOperation(initial: Operation | null, onFinished?: (operation: Operation) => void) {
  const [live, setLive] = useState<Operation | null>(null);
  const finishedRef = useRef(onFinished);
  const initialRef = useRef(initial);
  useLayoutEffect(() => {
    finishedRef.current = onFinished;
    initialRef.current = initial;
  });
  const id = initial?.id;
  useEffect(() => {
    const start = initialRef.current;
    if (!id || !start) return;
    // An idempotent replay of a finished import: nothing to follow.
    if (TERMINAL.has(start.state)) {
      finishedRef.current?.(start);
      return;
    }
    const controller = new AbortController();
    followOperation(id, { onOperation: setLive, signal: controller.signal }).then(
      (end) => {
        if (end.reason === 'finished') finishedRef.current?.(end.operation);
      },
      (error: unknown) => console.warn('[chapters] import stream failed', id, (error as Error).name),
    );
    return () => controller.abort();
  }, [id]);
  return live && live.id === id ? live : initial;
}
