// The end of an attempt the student did not choose (screen "Kvízy" 7): the time ran out and the quiz was submitted
// automatically (ASM-013), or the attempt was closed elsewhere (409 ATTEMPT_CLOSED, ASM-047). An alertdialog with the
// way to the result. Its own chunk (AttemptView loads it lazily): the dialog stack is not on the attempt's first load.
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Dialog } from '@mish/ui/dialog';
import styles from './Player.module.css';

export interface Ending {
  kind: 'expired' | 'closed';
  resultId: string | undefined;
}

export default function EndingDialog({ ending, onResult }: { ending: Ending; onResult: (resultId: string) => void }) {
  const { t } = useTranslation('quiz-player');
  const { resultId } = ending;
  const expired = ending.kind === 'expired';
  return (
    <Dialog
      role="alertdialog"
      isOpen
      title={expired ? t('player.expired.title') : t('player.closed.title')}
      closeLabel={t('common.close')}
      onOpenChange={(open) => {
        if (!open && resultId) onResult(resultId);
      }}
      actions={() =>
        resultId ? (
          <Button onPress={() => onResult(resultId)}>
            {expired ? t('player.expired.show') : t('player.closed.show')}
          </Button>
        ) : null
      }
    >
      <p className={styles.text}>{expired ? t('player.expired.text') : t('player.closed.text')}</p>
    </Dialog>
  );
}
