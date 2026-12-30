import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

/** Prefixed members of Safari before 16.4 (iPad); iPhone Safari has no element fullscreen at all. */
type FullscreenDocument = Document & {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type FullscreenElement = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };

/** `native` = the Fullscreen API; `fallback` = the element fills the window by CSS (`data-fullscreen`). */
export type FullscreenMode = 'native' | 'fallback' | null;

const fullscreenElement = (doc: FullscreenDocument) => doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;

function requestNative(element: FullscreenElement): Promise<void> | null {
  const doc = element.ownerDocument as FullscreenDocument;
  if (!(doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled)) return null;
  if (typeof element.requestFullscreen === 'function') return element.requestFullscreen();
  if (typeof element.webkitRequestFullscreen === 'function') return Promise.resolve(element.webkitRequestFullscreen());
  return null;
}

async function exitNative(doc: FullscreenDocument): Promise<void> {
  if (typeof doc.exitFullscreen === 'function') await doc.exitFullscreen();
  else await doc.webkitExitFullscreen?.();
}

/** Marks every element outside `element`'s ancestor chain inert; returns those it marked (not already inert ones). */
function inertOutside(element: HTMLElement): HTMLElement[] {
  const marked: HTMLElement[] = [];
  for (let node: HTMLElement | null = element; node?.parentElement; node = node.parentElement) {
    for (const sibling of node.parentElement.children) {
      if (sibling === node || !(sibling instanceof HTMLElement) || sibling.hasAttribute('inert')) continue;
      if (sibling.tagName === 'SCRIPT' || sibling.tagName === 'STYLE') continue;
      sibling.setAttribute('inert', '');
      marked.push(sibling);
    }
  }
  return marked;
}

/**
 * The fallback takes the element out of the page's flow: its box keeps the height meanwhile, or a shorter page would
 * move what is read (#901). Returns what gives the box back.
 */
function holdRoom(element: HTMLElement): () => void {
  const box = element.parentElement;
  if (!box) return () => undefined;
  const before = box.style.minBlockSize;
  box.style.minBlockSize = `${element.getBoundingClientRect().height}px`;
  return () => {
    box.style.minBlockSize = before;
  };
}

/**
 * Fullscreen for the scene stage (#268): the Fullscreen API where the browser has it, otherwise – iPhone Safari, an
 * iframe without `allowfullscreen`, a refused request – a CSS fallback in which the element covers the window. Escape
 * leaves either: the browser handles it for the API, a document listener for the fallback.
 */
export function useFullscreen(
  ref: RefObject<HTMLElement | null>,
  /** In the fallback: an Escape nothing else took is offered here first; `true` = taken, the full screen stays. */
  beforeLeaving?: () => boolean,
) {
  const [mode, setMode] = useState<FullscreenMode>(null);
  const releaseRef = useRef<() => void>(undefined);
  const takenRef = useRef(beforeLeaving);
  useEffect(() => {
    takenRef.current = beforeLeaving;
  });

  // The browser leaves fullscreen on its own (Esc, a system gesture): only the change event says so.
  useEffect(() => {
    const onChange = () => {
      const doc = document as FullscreenDocument;
      const element = ref.current;
      setMode((current) => {
        if (element && fullscreenElement(doc) === element) return 'native';
        return current === 'native' ? null : current;
      });
    };
    document.addEventListener('fullscreenchange', onChange);
    document.addEventListener('webkitfullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      document.removeEventListener('webkitfullscreenchange', onChange);
    };
  }, [ref]);

  // The fallback: Escape leaves it – on the window, after every inner listener, and only when no inner control (a
  // select, a tooltip) took that Escape for itself. Meanwhile the rest of the page is inert (no focus, no clicks behind
  // the overlay) and does not scroll; both are restored on leaving.
  useEffect(() => {
    const element = ref.current;
    if (mode !== 'fallback' || !element) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (takenRef.current?.()) event.preventDefault();
      else setMode(null);
    };
    window.addEventListener('keydown', onKey);
    const inerted = inertOutside(element);
    const root = element.ownerDocument.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      for (const other of inerted) other.removeAttribute('inert');
      root.style.overflow = overflow;
      releaseRef.current?.();
    };
  }, [mode, ref]);

  const toggle = useCallback(async () => {
    const element = ref.current as FullscreenElement | null;
    if (!element) return;
    if (mode === 'native') {
      try {
        await exitNative(element.ownerDocument as FullscreenDocument);
      } catch (error) {
        // Already left (the browser's own Esc raced the button): nothing to undo.
        console.warn('@mish/3d-viewer: leaving fullscreen failed', error);
      }
      setMode(null);
      return;
    }
    if (mode === 'fallback') {
      setMode(null);
      return;
    }
    try {
      const request = requestNative(element);
      if (request) {
        await request;
        setMode('native');
        return;
      }
    } catch (error) {
      // Refused (permissions policy, not a user gesture): the CSS fallback still gives the room.
      console.warn('@mish/3d-viewer: fullscreen refused, the stage covers the window instead', error);
    }
    // Measured before the element leaves its place.
    releaseRef.current = holdRoom(element);
    setMode('fallback');
  }, [mode, ref]);

  return { active: mode !== null, mode, toggle };
}
