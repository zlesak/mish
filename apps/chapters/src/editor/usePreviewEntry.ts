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
  /** A step back is on its way: a second one would leave the editor. */
  const closingRef = useRef(false);
  const steppedRef = useRef(false);
  useEffect(() => {
    closingRef.current = false;
    if (stale && !steppedRef.current) void navigate(-1);
    steppedRef.current = stale;
  }, [open, stale, navigate]);
  return {
    open,
    token,
    show: () => {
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
