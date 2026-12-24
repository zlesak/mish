import { useEffect, useMemo, useRef, useState } from 'react';

/**
 * One object URL per file, the same one for as long as the file is listed: a changing URL would be a new file to the
 * viewer (#787). It is made when first asked for, and revoked when its file leaves the list or the component unmounts.
 */
export function useObjectUrls(files: readonly Blob[]): (file: Blob) => string {
  const [made] = useState(() => new Map<Blob, string>());
  const listed = useMemo(() => new Set(files), [files]);
  const mountedRef = useRef(false);

  // After the children's effects: the viewer has already been told that the file is gone.
  useEffect(() => {
    for (const [file, url] of made)
      if (!listed.has(file)) {
        URL.revokeObjectURL(url);
        made.delete(file);
      }
  }, [made, listed]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // Strict mode runs this and mounts again at once: only a real unmount revokes.
      queueMicrotask(() => {
        if (mountedRef.current) return;
        for (const url of made.values()) URL.revokeObjectURL(url);
        made.clear();
      });
    };
  }, [made]);

  return (file) => {
    let url = made.get(file);
    if (url === undefined) made.set(file, (url = URL.createObjectURL(file)));
    return url;
  };
}
