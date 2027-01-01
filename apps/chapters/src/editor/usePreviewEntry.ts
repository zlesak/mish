import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

export const markOf = (state: unknown) => (state as { studentPreview?: string } | null)?.studentPreview;

/**
 * The student preview is an entry of the history of its own (#994), so that Back (also a phone's gesture) closes it. It
 * has the editor's address, which the leave question lets pass, and the token of this form: Forward opens it again, and
 * an entry left over from another form (a reload) is stepped back from.
 */
export function usePreviewEntry() {
  const location = useLocation();
  const navigate = useNavigate();
  const [token] = useState(() => Math.random().toString(36).slice(2));
  const mark = markOf(location.state);
  const open = mark === token;
  const stale = mark !== undefined && !open;
  /** One press, one entry: a second press may come before the entry is on the screen. */
  const showingRef = useRef(false);
  /** Closing was asked for: it goes back for as long as an entry of the preview is on the screen. */
  const closingRef = useRef(false);
  /** The entry already stepped back from (StrictMode runs the effect twice). */
  const steppedRef = useRef<string>(undefined);
  useEffect(() => {
    if (steppedRef.current === location.key) return;
    showingRef.current = open;
    const back = stale || (closingRef.current && open);
    steppedRef.current = back ? location.key : undefined;
    if (back) void navigate(-1);
    else closingRef.current = false;
  }, [location.key, open, stale, navigate]);
  return {
    open,
    token,
    show: () => {
      if (showingRef.current) return;
      showingRef.current = true;
      const { search, hash, state } = location;
      void navigate(
        { search, hash },
        { state: { ...(state as object | null), studentPreview: token, keepFocus: true } },
      );
    },
    close: () => {
      if (!open || closingRef.current) return;
      closingRef.current = true;
      void navigate(-1);
    },
  };
}
