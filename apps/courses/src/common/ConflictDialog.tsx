import { useRef, useState } from 'react';
import { Button } from '@mish/ui/button';
import { LazyDialog } from '@mish/ui/notification';
import { useProblemText } from './problem';

export interface ConflictDialogProps<T> {
  isOpen: boolean;
  onClose: () => void;
  /** Reads the stored version. */
  read: () => Promise<T>;
  /** Puts it into the form, over what the author typed: only after "Načíst aktuální verzi". */
  apply: (fresh: T) => void;
  texts: { title: string; text: string; note: string; back: string; reload: string; close: string; loading: string };
}

/** Someone else saved first: the typed text stays until the author asks for the stored version. */
export function ConflictDialog<T>({ isOpen, onClose, read, apply, texts }: ConflictDialogProps<T>) {
  const problemText = useProblemText();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // The read that may still fill the fields; closing the dialog gives it up.
  const loadRef = useRef(0);

  const close = () => {
    loadRef.current++;
    setLoading(false);
    setError('');
    onClose();
  };
  const load = async () => {
    const own = ++loadRef.current;
    setLoading(true);
    setError('');
    try {
      const fresh = await read();
      if (own !== loadRef.current) return;
      apply(fresh);
      close();
    } catch (failure) {
      if (own !== loadRef.current) return;
      setError(problemText(failure));
      setLoading(false);
    }
  };

  return (
    <LazyDialog
      isOpen={isOpen}
      onOpenChange={(open) => !open && close()}
      role="alertdialog"
      title={texts.title}
      closeLabel={texts.close}
      actions={() => (
        <>
          <Button variant="secondary" onPress={close}>
            {texts.back}
          </Button>
          <Button isPending={loading} pendingLabel={texts.loading} onPress={() => void load()}>
            {texts.reload}
          </Button>
        </>
      )}
    >
      <p>{texts.text}</p>
      <p>{texts.note}</p>
      {error ? <p role="alert">{error}</p> : null}
    </LazyDialog>
  );
}
