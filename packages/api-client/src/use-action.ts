import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';

interface Press<K> {
  key: K;
  request: () => Promise<unknown>;
}

/**
 * One write of a page, as a mutation: `request` does the whole of it, what follows the answer and the failure included,
 * and goes on when the page is left. Never retried, and sent at once also without a connection (TanStack Query would
 * otherwise hold it and send it later on its own).
 *
 * While the write of a `key` runs, another press of it does nothing. `pending` is the key of the last one started, while
 * it runs.
 */
export function useAction<K extends string = 'run'>() {
  // Known at once: `isPending` of the mutation follows a moment after the press, and after what the request changed.
  const [running] = useState(() => new Set<K>());
  const { mutateAsync, isPending, variables } = useMutation({
    mutationFn: async ({ key, request }: Press<K>) => {
      try {
        await request();
      } finally {
        running.delete(key);
      }
    },
    networkMode: 'always',
    retry: false,
    gcTime: 0,
  });
  return {
    pending: isPending && running.has(variables.key) ? variables.key : null,
    isRunning: () => running.size > 0,
    run: (request: () => Promise<unknown>, key: K = 'run' as K): Promise<void> => {
      if (running.has(key)) return Promise.resolve();
      running.add(key);
      return mutateAsync({ key, request });
    },
  };
}
