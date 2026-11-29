import { Moon, Sun } from 'lucide-react';
import { useTranslation } from '@mish/i18n';
import { setThemeMode, useThemeMode } from '../prefs/theme';
import styles from './HeaderActions.module.css';

/**
 * Light/dark switch in the header (#61): a toggle button with one fixed name, "Tmavý režim", and `aria-pressed` = dark
 * mode on (DEVCR-V5 NIT 1: a name that changes with the state would read "switch to light mode, pressed"; the design's
 * "Přepnout na …" wording is dropped for that). Tooltip = the name. The icon shows what a press switches to. The
 * choice is remembered (prefs/theme); "follow the system" is in the profile.
 */
export function ThemeToggle() {
  const { t } = useTranslation('shell');
  const { effective } = useThemeMode();
  const dark = effective === 'dark';
  const label = t('header.dark');
  const Icon = dark ? Sun : Moon;
  return (
    <button
      type="button"
      className={styles.icon}
      aria-pressed={dark}
      aria-label={label}
      title={label}
      onClick={() => setThemeMode(dark ? 'light' : 'dark')}
    >
      <Icon className={styles.glyph} strokeWidth={1.75} aria-hidden="true" focusable="false" />
    </button>
  );
}
