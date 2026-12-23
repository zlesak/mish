import { useEffect, useState } from 'react';
import { noteFailedLoad } from '@mish/ui/app-header';

/** A load that takes longer counts as failed: a request is waiting for the person meanwhile. */
const LOAD_LIMIT_MS = 5_000;

/**
 * The lazy parts of the re-login: asked for once wanted, and again the next time after a load that failed. `missing` =
 * they have not arrived this time, so a plain message stands for them.
 */
export function useSessionParts<T>(wanted: boolean, load: () => Promise<T>, name: string) {
  const [parts, setParts] = useState<T | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    if (!wanted || parts) return;
    // False once the answer is for an opening that is over.
    let current = true;
    const late = setTimeout(() => setMissing(true), LOAD_LIMIT_MS);
    load().then(
      (loaded) => {
        clearTimeout(late);
        setParts(() => loaded);
      },
      (error: unknown) => {
        clearTimeout(late);
        noteFailedLoad(error);
        console.error(`${name} failed to load`, (error as Error | undefined)?.name);
        if (current) setMissing(true);
      },
    );
    return () => {
      current = false;
      clearTimeout(late);
      // The next opening waits for its own load.
      setMissing(false);
    };
  }, [wanted, parts, load, name]);
  return { parts, missing };
}
