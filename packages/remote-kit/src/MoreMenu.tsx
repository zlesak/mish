// The one quiet menu of a thing in a list (#994): a subchapter, a question. Texts and actions are the caller's.
import { useRef, useState } from 'react';
import { Button } from '@mish/ui/button';
import { LazySection, lazyRetry } from '@mish/ui/notification';

// The menu (React Aria popover) loads on the first press, never with the editor page.
const MenuButton = lazyRetry(() => import('@mish/ui/menu').then((m) => ({ default: m.MenuButton })));

export interface MoreAction {
  /** Unlike in every other action of the menu. */
  label: string;
  shortcut?: string | undefined;
  isDisabled?: boolean | undefined;
  run: () => void;
}

const dots = (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true" focusable="false">
    <circle cx="5" cy="12" r="2" />
    <circle cx="12" cy="12" r="2" />
    <circle cx="19" cy="12" r="2" />
  </svg>
);

export interface MoreMenuProps {
  /** The name of the button. */
  label: string;
  actions: readonly MoreAction[];
  /** The button's own words, for a menu that says what it offers; without them it is "⋯". */
  text?: string | undefined;
  isDisabled?: boolean | undefined;
}

export function MoreMenu({ label, actions, text, isDisabled }: MoreMenuProps) {
  const boxRef = useRef<HTMLSpanElement>(null);
  const [opened, setOpened] = useState(false);
  const variant = text ? 'quiet' : 'icon';
  const standIn = (
    <Button
      variant={variant}
      {...(isDisabled ? { isDisabled } : null)}
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={false}
      // WebKit does not focus a clicked button: a dialog would give the focus back to the page (#724).
      onPress={(event) => {
        (event.target as HTMLElement).focus();
        setOpened(true);
      }}
    >
      {text ?? dots}
    </Button>
  );
  return (
    <span ref={boxRef} data-control="menu">
      {opened ? (
        <LazySection onClose={() => setOpened(false)} fallback={standIn}>
          <MenuButton
            variant={variant}
            aria-label={label}
            noChevron={!text}
            openOnMount
            items={actions.map(({ label: id, shortcut, isDisabled }) => ({
              id,
              label: id,
              ...(shortcut ? { shortcut } : {}),
              ...(isDisabled ? { isDisabled } : {}),
            }))}
            onAction={(key) => {
              const action = actions.find((a) => a.label === key);
              // After the menu has closed: what the action opens gives the focus back to this button.
              if (action)
                setTimeout(() => {
                  boxRef.current?.querySelector('button')?.focus();
                  action.run();
                }, 0);
            }}
          >
            {text ?? dots}
          </MenuButton>
        </LazySection>
      ) : (
        standIn
      )}
    </span>
  );
}
