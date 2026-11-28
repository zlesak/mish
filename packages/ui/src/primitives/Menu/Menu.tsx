import type { ReactNode } from 'react';
import {
  Button as AriaButton,
  Menu as AriaMenu,
  MenuItem,
  MenuTrigger,
  Popover,
  type Key,
} from 'react-aria-components';
import { cx } from '../../internal/cx';
import buttonStyles from '../Button/Button.module.css';
import styles from './Menu.module.css';

export interface MenuAction {
  id: Key;
  label: string;
  /** Navigation item: rendered as a link. */
  href?: string;
  isDisabled?: boolean;
}

export interface MenuButtonProps {
  /** Content of the trigger button (text, or an icon with `aria-label`). */
  children: ReactNode;
  /** Accessible name when the trigger has no text. */
  'aria-label'?: string;
  items: MenuAction[];
  onAction?: (id: Key) => void;
  variant?: 'secondary' | 'quiet';
  /** Trigger on a navy surface (app header). */
  onNavy?: boolean;
  /** Open on first render (stories, tests). */
  defaultOpen?: boolean;
}

/** Menu button over React Aria `MenuTrigger` + `Menu` (arrow keys, typeahead, Escape, focus return). */
export function MenuButton({
  children,
  items,
  onAction,
  variant = 'secondary',
  onNavy,
  defaultOpen,
  ...aria
}: MenuButtonProps) {
  const disabledKeys = items.filter((i) => i.isDisabled).map((i) => i.id);
  return (
    <MenuTrigger defaultOpen={defaultOpen}>
      <AriaButton
        aria-label={aria['aria-label']}
        className={cx(buttonStyles.button, buttonStyles[variant], onNavy && styles.onNavy)}
      >
        {children}
        <span className={styles.chevron} aria-hidden="true" />
      </AriaButton>
      <Popover className={styles.popover} placement="bottom end">
        <AriaMenu items={items} onAction={onAction} disabledKeys={disabledKeys} className={styles.menu}>
          {(item) => (
            <MenuItem id={item.id} href={item.href} textValue={item.label} className={styles.item}>
              {item.label}
            </MenuItem>
          )}
        </AriaMenu>
      </Popover>
    </MenuTrigger>
  );
}
