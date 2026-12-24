import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import styles from './Contents.module.css';

export interface ContentsItem {
  /** The id of the section's element, which takes `tabIndex={-1}`: following the link gives it the focus. */
  id: string;
  title: string;
}

/** A section is in view once its top is this far down the window. */
const LINE = 1 / 3;
/** Ignores a sub-pixel difference of the scroll position. */
const STILL = 2;
/** The longest a page loaded at a section follows it: by then what was on its way has arrived. */
const FOLLOW_MS = 10_000;
/** What shows that the person has taken over the page. */
const TAKEN_OVER = ['wheel', 'touchstart', 'pointerdown', 'keydown', 'popstate'] as const;

const inView = (id: string): boolean => {
  const box = document.getElementById(id)?.getBoundingClientRect();
  return !!box && box.top < window.innerHeight && box.bottom > 0;
};

/**
 * The section in view: the last one whose top is above a line in the upper third of the window. Near the end of the page
 * the line moves down to the bottom of the window, so each short section there gets its turn. A chosen section (a link
 * of the contents, the fragment of the address) stays marked while it is in view and the page stays where the jump
 * ended.
 */
function useCurrentSection(ids: readonly string[]) {
  const { hash, key } = useLocation();
  const [current, setCurrent] = useState(ids[0]);
  const pinRef = useRef<{ id: string; at: number | null }>(undefined);
  const scheduleRef = useRef<() => void>(undefined);
  const list = ids.join(' ');

  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const pin = pinRef.current;
      if (pin) {
        pin.at ??= window.scrollY;
        if (Math.abs(window.scrollY - pin.at) < STILL && inView(pin.id)) return setCurrent(pin.id);
        pinRef.current = undefined;
      }
      const sections = list.split(' ');
      const left = document.documentElement.scrollHeight - window.innerHeight - window.scrollY;
      const usual = window.innerHeight * LINE;
      const line = window.scrollY > 0 ? Math.max(usual, window.innerHeight - left) : usual;
      const above = sections.filter((id) => {
        const element = document.getElementById(id);
        return !!element && element.getBoundingClientRect().top <= line;
      });
      const ended = window.scrollY > 0 && left <= STILL;
      setCurrent((ended ? sections.at(-1) : above.at(-1)) ?? sections[0]);
    };
    const soon = () => {
      frame ||= requestAnimationFrame(update);
    };
    scheduleRef.current = soon;
    soon();
    window.addEventListener('scroll', soon, { passive: true });
    window.addEventListener('resize', soon);
    // Sections grow when their data arrive.
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(soon);
    sizes?.observe(document.body);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', soon);
      window.removeEventListener('resize', soon);
      sizes?.disconnect();
    };
  }, [list]);

  const choose = useCallback((id: string) => {
    // The position is read in the next frame, after the jump.
    pinRef.current = { id, at: null };
    scheduleRef.current?.();
  }, []);

  useEffect(() => {
    const id = hash.slice(1);
    if (list.split(' ').includes(id)) choose(id);
  }, [hash, key, list, choose]);

  return [current, choose] as const;
}

/**
 * A page loaded (or reloaded) at the address of a section: the browser looks for the section before the page is drawn,
 * so it is scrolled to here, and followed while parts above it arrive and push it down, until the person takes over:
 * by an input, or by any scroll that is not from here (a drag of the scrollbar says nothing else). A scroll that comes
 * with a new height of the page is the browser holding its place, not the person.
 * This wins over the position a reload brings back, which is cut to the height the page has before its parts arrive.
 */
function useArrival(ids: readonly string[], choose: (id: string) => void) {
  const { hash } = useLocation();
  const [arrivedAt] = useState(() => hash.slice(1));
  const known = ids.includes(arrivedAt);
  const watched = ids.join(' ');

  useEffect(() => {
    if (!known) return;
    let sizes: ResizeObserver | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const listening = new AbortController();
    const stop = () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      sizes?.disconnect();
      listening.abort();
    };
    // Where the last scroll from here left the page.
    let left: { readonly top: number; readonly height: number } | undefined;
    const align = () => {
      document.getElementById(arrivedAt)?.scrollIntoView?.({ block: 'start', behavior: 'instant' });
      left = { top: window.scrollY, height: document.documentElement.scrollHeight };
      // With every alignment until it has taken: a section not drawn yet cannot take the focus.
      const target = document.getElementById(arrivedAt);
      if (document.activeElement === document.body) target?.focus({ preventScroll: true });
      choose(arrivedAt);
    };
    const scrolled = () => {
      if (!left || document.documentElement.scrollHeight !== left.height) return;
      if (Math.abs(window.scrollY - left.top) >= 2) stop();
    };
    // A frame later: after the focus and the scroll of a navigation inside the application.
    const frame = requestAnimationFrame(() => {
      if (!document.getElementById(arrivedAt)) return;
      align();
      if (typeof ResizeObserver !== 'undefined') {
        sizes = new ResizeObserver(align);
        sizes.observe(document.body);
        // And every section: a page no shorter than the window keeps its height while one of them changes.
        for (const id of watched.split(' ')) {
          const section = document.getElementById(id);
          if (section) sizes.observe(section);
        }
      }
      timer = setTimeout(stop, FOLLOW_MS);
    });
    TAKEN_OVER.forEach((type) => window.addEventListener(type, stop, { passive: true, signal: listening.signal }));
    window.addEventListener('scroll', scrolled, { passive: true, signal: listening.signal });
    return stop;
  }, [arrivedAt, known, watched, choose]);
}

/**
 * A page with its contents at the side (#666, the profile and the information page): a list of links that stays in
 * sight next to the text, under the header and above the cookie bar. A narrow window has the same links in a closed
 * disclosure above the text, or no contents at all (`narrow="hidden"`). The links are plain fragment links: the browser
 * scrolls to the section and gives it the focus.
 */
export function WithContents({
  label,
  items,
  narrow = 'disclosure',
  children,
}: {
  label: string;
  items: readonly ContentsItem[];
  narrow?: 'disclosure' | 'hidden';
  children: ReactNode;
}) {
  const ids = items.map((item) => item.id);
  const [current, choose] = useCurrentSection(ids);
  useArrival(ids, choose);
  const links = () => (
    <ul>
      {items.map((item) => (
        <li key={item.id}>
          <a
            href={`#${item.id}`}
            aria-current={item.id === current ? 'location' : undefined}
            onClick={(event) => {
              const disclosure = event.currentTarget.closest('details');
              if (disclosure) disclosure.open = false;
              choose(item.id);
            }}
          >
            {item.title}
          </a>
        </li>
      ))}
    </ul>
  );
  return (
    <div className={styles.layout}>
      <nav aria-label={label} className={narrow === 'hidden' ? `${styles.nav} ${styles.wideOnly}` : styles.nav}>
        <div className={styles.side}>{links()}</div>
        {narrow === 'disclosure' ? (
          <details className={styles.disclosure}>
            <summary>{label}</summary>
            {links()}
          </details>
        ) : null}
      </nav>
      <div className={styles.text}>{children}</div>
    </div>
  );
}
