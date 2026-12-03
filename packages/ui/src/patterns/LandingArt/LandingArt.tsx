import styles from './LandingArt.module.css';

/** The decorative composition of the hero (design "Úvod"): a dark panel with a grid of plus signs, a light and a red area. */
const PLUS_COUNT = 20;
export function HeroArt() {
  return (
    <div className={styles.art} aria-hidden="true">
      <div className={styles.artPanel} />
      <div className={styles.artLight} />
      <div className={styles.artRed} />
      <div className={styles.artGrid}>
        {Array.from({ length: PLUS_COUNT }, (_, index) => (
          <span key={index}>+</span>
        ))}
      </div>
    </div>
  );
}

/**
 * A faculty logo in both themes (#281). Both variants are in the markup and the CSS shows the one of the theme
 * (the same selectors as the tokens: data-theme, else prefers-color-scheme), so the first paint and the pre-render
 * never show the wrong one; the hidden one is display: none, which a lazy image does not fetch and a screen reader skips.
 */
export type Faculty = 'fim-uhk' | 'lfhk';
type LogoSize = { width: number; height: number };
function LogoVariant({
  id,
  theme,
  name,
  width,
  height,
}: LogoSize & { id: Faculty; theme: 'light' | 'dark'; name: string }) {
  return (
    <picture className={theme === 'light' ? styles.logoLight : styles.logoDark}>
      <source type="image/avif" srcSet={`/img/${id}-${theme}-480.avif`} />
      <source type="image/webp" srcSet={`/img/${id}-${theme}-480.webp`} />
      <img
        className={styles.facultyLogo}
        src={`/img/${id}-${theme}-480.png`}
        width={width}
        height={height}
        loading="lazy"
        decoding="async"
        alt={name}
      />
    </picture>
  );
}

const SIZES: Record<Faculty, LogoSize> = {
  'fim-uhk': { width: 480, height: 225 },
  lfhk: { width: 480, height: 207 },
};

export interface FacultyLogosProps {
  faculties: readonly { id: Faculty; name: string; href: string }[];
  /** Announces that the links open a new window, e.g. "(otevře se v novém okně)". */
  newWindow: string;
}

/** The faculty logos as a list of links to the faculties' sites, each in both themes. */
export function FacultyLogos({ faculties, newWindow }: FacultyLogosProps) {
  return (
    <ul className={styles.faculties}>
      {faculties.map(({ id, name, href }) => (
        <li key={id} className={id === 'lfhk' ? styles.facultyWide : styles.facultyNarrow}>
          <a className={styles.facultyLink} href={href} target="_blank" rel="noopener noreferrer">
            <LogoVariant id={id} theme="light" name={name} {...SIZES[id]} />
            <LogoVariant id={id} theme="dark" name={name} {...SIZES[id]} />
            <span className={styles.visuallyHidden}> {newWindow}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}
