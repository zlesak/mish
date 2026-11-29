import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { followOperation } from '@mish/api-client';
import type { Operation } from '@mish/api-client/operations';

/**
 * The live state of an asynchronous operation (SSE `followOperation`, W7): `model-processing` of a model shown in the
 * detail, `file-check` of an uploaded file. `undefined` until the first event; stops at a terminal state.
 */
export function useOperation(operationId: string | null | undefined, onFinished?: (operation: Operation) => void) {
  const [operation, setOperation] = useState<Operation | undefined>(undefined);
  const finishedRef = useRef(onFinished);
  useLayoutEffect(() => {
    finishedRef.current = onFinished;
  });
  useEffect(() => {
    if (!operationId) return;
    const controller = new AbortController();
    followOperation(operationId, { onOperation: setOperation, signal: controller.signal }).then(
      (end) => {
        if (end.reason === 'finished') finishedRef.current?.(end.operation);
      },
      (error: unknown) => console.warn('[models] operation stream failed', operationId, (error as Error).name),
    );
    return () => controller.abort();
  }, [operationId]);
  return operation;
}
