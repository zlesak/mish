import { useEffect, useState } from 'react';

export type Loaded<T> =
  { status: 'loading' } | { status: 'missing' } | { status: 'failed' } | { status: 'ready'; data: T };

/** One static JSON file of the release (`/docs/...`); 404 is "missing", anything else that fails is "failed". */
export function useDocsJson<T>(url: string): Loaded<T> {
  const [state, setState] = useState<{ url: string; result: Loaded<T> }>({ url, result: { status: 'loading' } });
  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { signal: controller.signal })
      .then(async (response): Promise<Loaded<T>> => {
        if (response.status === 404) return { status: 'missing' };
        if (!response.ok) return { status: 'failed' };
        return { status: 'ready', data: (await response.json()) as T };
      })
      .catch((): Loaded<T> => ({ status: 'failed' }))
      .then((result) => {
        if (!controller.signal.aborted) setState({ url, result });
      });
    return () => controller.abort();
  }, [url]);
  return state.url === url ? state.result : { status: 'loading' };
}
