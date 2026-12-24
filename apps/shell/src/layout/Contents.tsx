import { useEffect, useRef, useState, type ReactNode } from 'react';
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

/**
 * The section in view: the last one whose top is above a line in the upper third of the window, the last of all at the
 * end of the page. A chosen section (a link of the contents, the fragment of the address) stays marked while the page
 * stays where the jump ended, since the last sections of a page cannot be scrolled to the top.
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
        if (Math.abs(window.scrollY - pin.at) < STILL) return setCurrent(pin.id);
        pinRef.current = undefined;
      }
      const sections = list.split(' ');
      const ended =
        window.scrollY > 0 && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - STILL;
      const above = sections.filter((id) => {
        const element = document.getElementById(id);
        return !!element && element.getBoundingClientRect().top <= window.innerHeight * LINE;
      });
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

  const choose = (id: string) => {
    // The position is read in the next frame, after the jump.
    pinRef.current = { id, at: null };
    scheduleRef.current?.();
  };

  useEffect(() => {
    const id = hash.slice(1);
    if (list.split(' ').includes(id)) choose(id);
  }, [hash, key, list]);

  return [current, choose] as const;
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
  const [current, choose] = useCurrentSection(items.map((item) => item.id));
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
