import { lazy, Suspense } from 'react';
import type { DialogProps } from '../primitives/Dialog/Dialog';
import { Button } from '../primitives/Button/Button';

// The dialog's overlay stack is downloaded when the dialog first opens, never with the editor page (M2-7 measurement).
const Dialog = lazy(() => import('../primitives/Dialog/Dialog').then((module) => ({ default: module.Dialog })));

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
    <Suspense fallback={null}>
      <Dialog
        isOpen
        onOpenChange={(open) => !open && props.onStay()}
        role="alertdialog"
        title={props.title}
        closeLabel={props.closeLabel}
        actions={actions}
      >
        <p>{props.text}</p>
      </Dialog>
    </Suspense>
  );
}
