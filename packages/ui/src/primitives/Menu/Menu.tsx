import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Button as AriaButton,
  Keyboard,
  Menu as AriaMenu,
  MenuItem,
  MenuTrigger,
  Popover,
  Text,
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
  /** The keys that do the same without the menu ("Alt ↑"), shown beside the label. */
  shortcut?: string;
}

export interface MenuButtonProps {
  /** Content of the trigger button (text, or an icon with `aria-label`). */
  children: ReactNode;
  /** Accessible name when the trigger has no text. */
  'aria-label'?: string;
  items: MenuAction[];
  onAction?: (id: Key) => void;
  /**
   * The host's router, for items with an `href`. React Aria keeps a press on an item to itself, so no listener on the
   * document hears of it: without this the browser loads the page anew (#762).
   */
  onNavigate?: (href: string) => void;
  variant?: 'secondary' | 'quiet' | 'icon';
  /** A trigger whose content already says that it opens a menu ("⋯"). */
  noChevron?: boolean;
  /** Trigger on a navy surface (app header). */
  onNavy?: boolean;
  /** Open on first render (stories, tests). */
  defaultOpen?: boolean;
  /**
   * Open on mount with focus on the first item, as if the user had opened it from the keyboard: for a menu whose code
   * loads only when the user presses a stand-in trigger (the shell's account menu, nfr.md 225 kB condition).
   */
  openOnMount?: boolean;
  /** Of the trigger, for a caller that looks it up or whose trigger is more than a word (#994). */
  id?: string;
  className?: string;
}

/** Menu button over React Aria `MenuTrigger` + `Menu` (arrow keys, typeahead, Escape, focus return). */
export function MenuButton({
  children,
  items,
  onAction,
  onNavigate,
  variant = 'secondary',
  noChevron,
  onNavy,
  defaultOpen,
  openOnMount,
  id,
  className,
  ...aria
}: MenuButtonProps) {
  const disabledKeys = items.filter((i) => i.isDisabled).map((i) => i.id);
  // openOnMount: the trigger takes focus first and the menu opens right after mount, so closing it returns focus to
  // the trigger (the popover remembers the element focused when it opened; the stand-in trigger is gone by then).
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [isOpen, setIsOpen] = useState(Boolean(defaultOpen));
  useEffect(() => {
    if (!openOnMount) return;
    triggerRef.current?.focus();
    const frame = requestAnimationFrame(() => setIsOpen(true));
    return () => cancelAnimationFrame(frame);
  }, [openOnMount]);
  return (
    <MenuTrigger isOpen={isOpen} onOpenChange={setIsOpen}>
      <AriaButton
        ref={triggerRef}
        id={id}
        aria-label={aria['aria-label']}
        className={cx(buttonStyles.button, buttonStyles[variant], onNavy && styles.onNavy, className)}
      >
        {children}
        {noChevron ? null : <span className={styles.chevron} aria-hidden="true" />}
      </AriaButton>
      <Popover className={styles.popover} placement="bottom end">
        <AriaMenu
          items={items}
          onAction={onAction}
          disabledKeys={disabledKeys}
          autoFocus={openOnMount ? 'first' : undefined}
          className={styles.menu}
        >
          {(item) => (
            <MenuItem
              id={item.id}
              href={item.href}
              textValue={item.label}
              className={styles.item}
              onClick={(event) => {
                // A modified press opens the page elsewhere.
                if (!onNavigate || !item.href || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
                  return;
                event.preventDefault();
                onNavigate(item.href);
              }}
            >
              {item.shortcut ? (
                <>
                  <Text slot="label">{item.label}</Text>
                  <Keyboard className={styles.shortcut}>{item.shortcut}</Keyboard>
                </>
              ) : (
                item.label
              )}
            </MenuItem>
          )}
        </AriaMenu>
      </Popover>
    </MenuTrigger>
  );
}
