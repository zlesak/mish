// The end of an attempt the student did not choose (screen "Kvízy" 7): the time ran out and the quiz was submitted
// automatically (ASM-013), or the attempt was closed elsewhere (409 ATTEMPT_CLOSED, ASM-047). An alertdialog with the
// way to the result. R65 (ASM-063): answers the closed attempt does not hold are named, with the reason: the time ran
// out (`deadline + 15 s`), or the attempt was submitted elsewhere (another tab). Its own chunk (AttemptView loads it
// lazily): the dialog stack is not on the attempt's first load.
import { useEffect } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Dialog } from '@mish/ui/dialog';
import styles from './Player.module.css';

export interface Ending {
  kind: 'expired' | 'closed';
  resultId: string | undefined;
  /** Numbers of questions whose last answer the closed attempt does not hold (ASM-063); empty or absent = none. */
  uncounted?: number[];
  /** Why they are missing: the time ran out (default), or the attempt was submitted elsewhere (DEVCR NIT-3). */
  reason?: LostReason;
}

/** 'refused': the server had not accepted them, which the page said then. */
export type LostReason = 'time' | 'elsewhere' | 'refused';

export default function EndingDialog({ ending, onResult }: { ending: Ending; onResult: (resultId: string) => void }) {
  const { t } = useTranslation('quiz-player');
  const { resultId } = ending;
  // The browser's full screen shows only the model with its letters, so this dialog would stand unseen behind it (#613).
  useEffect(() => {
    // eslint-disable-next-line mish/no-dropped-rejection -- refused when full screen has already ended
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  }, []);
  const expired = ending.kind === 'expired';
  // "Answers you were still writing were included" is not true when some were not (ASM-063).
  const lost = (ending.uncounted?.length ?? 0) > 0;
  const lostText = () => {
    if (ending.reason === 'elsewhere') return t('player.lost.submitted');
    return ending.reason === 'refused' ? t('player.lost.refused') : t('player.lost.closed');
  };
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
      <p className={styles.text}>{lost ? lostText() : expired ? t('player.expired.text') : t('player.closed.text')}</p>
      {lost ? (
        <p className={styles.text} data-testid="uncounted">
          {t('player.lost.list', { count: ending.uncounted!.length, numbers: ending.uncounted!.join(', ') })}
        </p>
      ) : null}
    </Dialog>
  );
}
