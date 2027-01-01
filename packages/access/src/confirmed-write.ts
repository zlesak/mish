// A write that may have been done although no answer came (#679): what stands is read again and says which it was.
import { useState } from 'react';
import { failureOutcome, useAction } from '@mish/api-client';

export interface ConfirmedWrite<T> {
  send: () => Promise<T>;
  /**
   * After `unsure`: reads anew; true when what was asked for stands. It may also mark the focus and keep the list it
   * read, both before `done` or `unknown` run.
   */
  holds: () => Promise<boolean>;
  /** Failures after which the write may have been done; default: no usable answer. */
  unsure?: (error: unknown) => boolean;
  /** Done: the answer, or the failure after which the read showed it. */
  done: (answer: { value: T } | { lost: unknown }) => void | Promise<void>;
  refused: (error: unknown) => void | Promise<void>;
  /** Not answered, and the read does not show it. */
  unknown: (error: unknown) => void;
}

const noAnswer = (error: unknown) => failureOutcome(error) === 'unanswered';

export async function confirmedWrite<T>({
  send,
  holds,
  unsure = noAnswer,
  done,
  refused,
  unknown,
}: ConfirmedWrite<T>): Promise<void> {
  let value: T;
  try {
    value = await send();
  } catch (error) {
    if (!unsure(error)) return refused(error);
    if (await holds()) return done({ lost: error });
    return unknown(error);
  }
  return done({ value });
}

/** The state of a confirmed write behind a dialog: the row asked about, what the dialog says, and one write at a time. */
export function useConfirmedWrite<Row>() {
  const [target, setTarget] = useState<Row | null>(null);
  const [error, setError] = useState('');
  const action = useAction();
  return {
    target,
    setTarget,
    error,
    setError,
    pending: action.pending !== null,
    /** `offline`: said instead of sending, so that nothing reaches the server. */
    write<T>(offline: string, write: (target: Row) => ConfirmedWrite<T>): void {
      if (!target) return;
      setError('');
      if (!navigator.onLine) return setError(offline);
      void action.run(() => confirmedWrite(write(target)));
    },
  };
}
