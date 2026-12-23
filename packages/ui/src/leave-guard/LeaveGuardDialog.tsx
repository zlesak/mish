import type { DialogProps } from '../primitives/Dialog/Dialog';
import { Button } from '../primitives/Button/Button';
// By the package's name, so that the shell takes the shared module and does not bundle it a second time.
import { LazyDialog } from '@mish/ui/notification';

export interface LeaveGuardDialogProps {
  isOpen: boolean;
  title: string;
  /** What is lost; the app says which entity ("Kapitola má neuložené změny ..."). */
  text: string;
  closeLabel: string;
  stayLabel: string;
  leaveLabel: string;
  /** The third choice ("Uložit jako koncept" / "Uložit změny"); absent = a two-choice dialog. */
  saveLabel?: string | undefined;
  onStay: () => void;
  onLeave: () => void;
  onSave?: (() => void) | undefined;
}

/** "Odejít bez uložení?" with Zůstat / Odejít bez uložení / Uložit jako koncept (NAV-006). Renders nothing while closed. */
export function LeaveGuardDialog(props: LeaveGuardDialogProps) {
  if (!props.isOpen) return null;
  const actions: DialogProps['actions'] = () => (
    <>
      <Button variant="quiet" onPress={props.onStay}>
        {props.stayLabel}
      </Button>
      <Button variant="secondary" onPress={props.onLeave}>
        {props.leaveLabel}
      </Button>
      {props.saveLabel && props.onSave ? <Button onPress={props.onSave}>{props.saveLabel}</Button> : null}
    </>
  );
  return (
    <LazyDialog
      // Its code did not arrive: the question is then asked in a plain message, so that the author can still leave.
      question={props}
      isOpen
      onOpenChange={(open) => !open && props.onStay()}
      role="alertdialog"
      title={props.title}
      closeLabel={props.closeLabel}
      actions={actions}
    >
      <p>{props.text}</p>
    </LazyDialog>
  );
}
