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

/** `label`: the name of the button, which has no text of its own. */
export function MoreMenu({ label, actions }: { label: string; actions: readonly MoreAction[] }) {
  const boxRef = useRef<HTMLSpanElement>(null);
  const [opened, setOpened] = useState(false);
  const standIn = (
    <Button
      variant="icon"
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={false}
      // WebKit does not focus a clicked button: a dialog would give the focus back to the page (#724).
      onPress={(event) => {
        (event.target as HTMLElement).focus();
        setOpened(true);
      }}
    >
      {dots}
    </Button>
  );
  return (
    <span ref={boxRef} data-control="menu">
      {opened ? (
        <LazySection onClose={() => setOpened(false)} fallback={standIn}>
          <MenuButton
            variant="icon"
            aria-label={label}
            noChevron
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
            {dots}
          </MenuButton>
        </LazySection>
      ) : (
        standIn
      )}
    </span>
  );
}
