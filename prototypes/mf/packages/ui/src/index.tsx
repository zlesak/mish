import './tokens.css';
import { createContext, useContext, type ReactNode, type ButtonHTMLAttributes } from 'react';
import styles from './ui.module.css';

export const UI_PACKAGE_VERSION = '0.1.0';

/** Primitive 1: button; `buttonClassName` gives links the same look. */
export function Button({ className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button className={[styles.button, className].filter(Boolean).join(' ')} {...rest} />;
}
export const buttonClassName = styles.button;

/** Primitive 2: card with a heading of the right level (headings must not skip levels). */
export function Card({ title, level = 2, children }: { title: string; level?: 2 | 3; children: ReactNode }) {
  const H = level === 2 ? 'h2' : 'h3';
  return (
    <section className={styles.card} aria-label={title}>
      <H className={styles.cardTitle}>{title}</H>
      {children}
    </section>
  );
}

/**
 * Stand-in for a cross-remote context such as @mish/i18n or @mish/auth: the shell provides it,
 * remotes read it. If @mish/ui were duplicated in a remote, useUi() there would see the default
 * value instead of the shell's (the prototype's Playwright check compares identities).
 */
export interface UiContextValue {
  locale: string;
  t: (key: string) => string;
}
const fallback: UiContextValue = { locale: 'missing-provider', t: (k) => k };
const UiContext = createContext<UiContextValue>(fallback);
export function UiProvider({ value, children }: { value: UiContextValue; children: ReactNode }) {
  return <UiContext.Provider value={value}>{children}</UiContext.Provider>;
}
export const useUi = () => useContext(UiContext);
