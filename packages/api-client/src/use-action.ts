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
 * While the write of a `key` runs, another press of it does nothing. `pending` is the key of the last one started that
 * still runs.
 */
export function useAction<K extends string = 'run'>() {
  // Known at once: a second press may come before the next render.
  const [running] = useState(() => new Set<K>());
  const [shown, setShown] = useState<K | null>(null);
  const show = () => setShown([...running].at(-1) ?? null);
  const { mutateAsync } = useMutation({
    mutationFn: async ({ key, request }: Press<K>) => {
      try {
        await request();
      } finally {
        running.delete(key);
        show();
      }
    },
    networkMode: 'always',
    retry: false,
  });
  return {
    pending: shown,
    isRunning: () => running.size > 0,
    run: (request: () => Promise<unknown>, key: K = 'run' as K): Promise<void> => {
      if (running.has(key)) return Promise.resolve();
      running.add(key);
      show();
      return mutateAsync({ key, request });
    },
  };
}
