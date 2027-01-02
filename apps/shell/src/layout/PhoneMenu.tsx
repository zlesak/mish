// The sheet of the phone menu (#655): loaded when the header's button is pressed, never with the page. It offers what
// the wider header offers, through the same items and actions.
import {
  BookOpen,
  Box,
  ChartColumn,
  CircleHelp,
  CircleUserRound,
  Compass,
  GraduationCap,
  Languages,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Moon,
  Sun,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useEffectEvent, useRef } from 'react';
import { useLocation } from 'react-router';
import { useAuth } from '@mish/auth';
import { useTranslation } from '@mish/i18n';
import { Dialog } from '@mish/ui/dialog';
import { paths } from '../paths';
import type { RemoteName } from '../remotes';
import { useLanguageSwitch } from './LanguageSwitch';
import { accountItems, runAccountAction, type AccountItem } from './accountItems';
import { useDarkSwitch } from './ThemeToggle';
import styles from './PhoneMenu.module.css';

export interface ModuleItem {
  id: 'dashboard' | 'groups' | RemoteName;
  label: string;
  href: string;
  isCurrent: boolean;
}

const MODULE_ICONS: Record<ModuleItem['id'], LucideIcon> = {
  dashboard: LayoutDashboard,
  models: Box,
  chapters: BookOpen,
  quizzes: ListChecks,
  courses: GraduationCap,
  groups: Users,
};

const ACCOUNT_ICONS: Record<AccountItem['id'], LucideIcon> = {
  profile: CircleUserRound,
  'my-results': ChartColumn,
  tour: Compass,
  'sign-out': LogOut,
};

function Glyph({ icon: Icon }: { icon: LucideIcon }) {
  return <Icon className={styles.glyph} strokeWidth={1.75} aria-hidden="true" focusable="false" />;
}

export function PhoneMenu({ items, close }: { items: readonly ModuleItem[]; close: () => void }) {
  const { t } = useTranslation('shell');
  const { user } = useAuth();
  const theme = useDarkSwitch();
  const language = useLanguageSwitch();
  // A chosen page closes the sheet once the router takes it. An editor with unsaved changes asks first: the sheet then
  // stays under the question, so "Zůstat" returns to the link that was pressed, and leaving closes it.
  const { key } = useLocation();
  const openedAtRef = useRef(key);
  const closeChosen = useEffectEvent(close);
  useEffect(() => {
    if (key !== openedAtRef.current) closeChosen();
  }, [key]);
  // A visitor has no modules and no account, the language instead (NAV-020).
  const account = user ? accountItems(t) : [];
  const entry = (item: AccountItem) => (
    <li key={item.id}>
      {item.href ? (
        <a href={item.href} className={styles.row}>
          <Glyph icon={ACCOUNT_ICONS[item.id]} />
          {item.label}
        </a>
      ) : (
        <button
          type="button"
          className={styles.row}
          onClick={() => {
            // First closed, so what the action opens finds the focus back on the header's button.
            close();
            runAccountAction(item.id, t);
          }}
        >
          <Glyph icon={ACCOUNT_ICONS[item.id]} />
          {item.label}
        </button>
      )}
    </li>
  );
  return (
    <Dialog
      placement="sheet"
      title={user?.name ?? t('nav.menu')}
      closeLabel={t('session.close')}
      isOpen
      onOpenChange={(open) => !open && close()}
    >
      <>
        {user ? (
          <nav aria-label={t('nav.label')}>
            <ul className={styles.modules}>
              {items.map((item) => (
                <li key={item.id}>
                  <a
                    href={item.href}
                    aria-current={item.isCurrent ? 'page' : undefined}
                    className={`${styles.row} ${styles.module}`}
                  >
                    <Glyph icon={MODULE_ICONS[item.id]} />
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        ) : null}
        <ul className={user ? styles.second : `${styles.second} ${styles.visitor}`}>
          {account.filter((item) => item.href).map(entry)}
          <li>
            <a href={paths.docs} className={styles.row}>
              <Glyph icon={CircleHelp} />
              {t('header.docs')}
            </a>
          </li>
          {account.filter((item) => item.id === 'tour').map(entry)}
          {language ? (
            <li>
              <button type="button" className={styles.row} lang={language.lang} onClick={language.toggle}>
                <Glyph icon={Languages} />
                {language.label}
              </button>
            </li>
          ) : null}
          <li>
            <button type="button" className={styles.row} aria-pressed={theme.dark} onClick={theme.toggle}>
              <Glyph icon={theme.dark ? Sun : Moon} />
              {theme.label}
            </button>
          </li>
          {account.filter((item) => item.id === 'sign-out').map(entry)}
        </ul>
      </>
    </Dialog>
  );
}
