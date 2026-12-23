import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { followOperation } from '@mish/api-client';
import type { Operation } from '@mish/api-client/operations';

/** How often the resource is read while its operation cannot be followed. */
const UNFOLLOWED_POLL_MS = 10_000;

/**
 * The live state of an asynchronous operation (SSE `followOperation`, W7): `model-processing` of a model shown in the
 * detail, `file-check` of an uploaded file. `undefined` until the first event; stops at a terminal state.
 *
 * With `onUnfollowed`, a stream that is refused (someone else's operation, OPS-003) or superseded by another tab calls
 * it at a calm interval instead, for the caller to read the resource itself, until `operationId` changes or the page is
 * left.
 */
export function useOperation(
  operationId: string | null | undefined,
  onFinished?: (operation: Operation) => void,
  onUnfollowed?: () => void,
) {
  const [operation, setOperation] = useState<Operation | undefined>(undefined);
  const finishedRef = useRef(onFinished);
  const unfollowedRef = useRef(onUnfollowed);
  useLayoutEffect(() => {
    finishedRef.current = onFinished;
    unfollowedRef.current = onUnfollowed;
  });
  useEffect(() => {
    if (!operationId) return;
    const controller = new AbortController();
    let poll: ReturnType<typeof setInterval> | undefined;
    const unfollowed = () => {
      if (!controller.signal.aborted && unfollowedRef.current)
        poll = setInterval(() => unfollowedRef.current?.(), UNFOLLOWED_POLL_MS);
    };
    followOperation(operationId, { onOperation: setOperation, signal: controller.signal }).then(
      (end) => {
        if (end.reason === 'finished') finishedRef.current?.(end.operation);
        else if (end.reason === 'superseded') unfollowed();
      },
      (error: unknown) => {
        console.warn('[models] operation stream failed', operationId, (error as Error).name);
        unfollowed();
      },
    );
    return () => {
      controller.abort();
      clearInterval(poll);
    };
  }, [operationId]);
  return operation;
}
