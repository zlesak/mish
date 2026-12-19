import { Button } from '../../primitives/Button/Button';
import { Notification } from '../../primitives/Notification/Notification';

export interface TourOfferProps {
  /** "Chcete si prohlédnout systém?"; the texts come from the app's catalogue. */
  title: string;
  text: string;
  startLabel: string;
  dismissLabel: string;
  onStart: () => void;
  onDismiss: () => void;
}

/**
 * The offer of the guided tour after the first sign-in (#456): a dismissible notice, never a tour that starts on its
 * own. Polite, so a screen reader hears it without being interrupted.
 */
export function TourOffer({ title, text, startLabel, dismissLabel, onStart, onDismiss }: TourOfferProps) {
  return (
    <Notification
      tone="info"
      title={title}
      live="polite"
      action={
        <>
          <Button variant="secondary" onPress={onDismiss}>
            {dismissLabel}
          </Button>
          <Button onPress={onStart}>{startLabel}</Button>
        </>
      }
    >
      {text}
    </Notification>
  );
}
