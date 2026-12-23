import { useLayoutEffect, useRef } from 'react';
import { PAGE_TITLE_ID } from '../patterns/Page/ids';
import { Button } from '../primitives/Button/Button';
import { Notification } from '../primitives/Notification/Notification';

export interface LocalDraftOfferProps {
  /** "Obnovit rozepsanou verzi z 14:32?" and the like; the text comes from the app's catalogue. */
  title: string;
  /** Second line: the "changed in the meantime" warning when the server version moved on. */
  warning?: string | undefined;
  restoreLabel: string;
  discardLabel: string;
  onRestore: () => void;
  onDiscard: () => void;
}

/** The notice offering a stored, newer local version of the editor's content (R57) with two buttons. */
export function LocalDraftOffer({
  title,
  warning,
  restoreLabel,
  discardLabel,
  onRestore,
  onDiscard,
}: LocalDraftOfferProps) {
  const ref = useRef<HTMLDivElement>(null);
  // The offer can go away by itself (#584): the keyboard must not fall to the body with it.
  useLayoutEffect(() => {
    const notice = ref.current;
    return () => {
      if (notice?.contains(document.activeElement)) document.getElementById(PAGE_TITLE_ID)?.focus();
    };
  }, []);
  return (
    <div ref={ref}>
      <Notification
        tone={warning ? 'warning' : 'info'}
        title={title}
        live="polite"
        action={
          <>
            <Button variant="secondary" onPress={onDiscard}>
              {discardLabel}
            </Button>
            <Button onPress={onRestore}>{restoreLabel}</Button>
          </>
        }
      >
        {warning}
      </Notification>
    </div>
  );
}
