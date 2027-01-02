// The notices about a running attempt, above the question and never over the model. Their texts: noticeTexts.ts.
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { offlineTexts, staleText, submitErrorText, submitErrorTitle, type Stale } from './noticeTexts';
import type { SubmitErrorState } from './noticeTexts';
import { useProblemText } from './problem';
import styles from './Player.module.css';

/** A notice that takes the focus is read by that: not announced as well. */
const FOCUSED = { live: 'off' } as const;

interface NoticesProps extends SubmitErrorState {
  /** The minute before the end has come up; said by the notice only when it came up outside full screen (#876). */
  warning: { up: boolean; early: boolean; speak: boolean };
  /** Saves waiting for the connection; `null` when none does. */
  offline: { kept: boolean; pending: number } | null;
  stale: Stale;
  /** The notice about another window changed without a press while the focus was elsewhere. */
  spoken: boolean;
  refused: { writeLimit: boolean; number: number } | null;
  onSubmitAgain: () => void;
}

export function AttemptNotices(props: NoticesProps) {
  const { warning, offline, stale, spoken, refused, onSubmitAgain, ...submit } = props;
  const { error, sending, putOff, timed } = submit;
  return (
    <>
      {/* Keyed: the last minute is a new notice, so it is announced again. */}
      {warning.up ? (
        <TimeWarningNotice key={String(warning.early)} early={warning.early} speak={warning.speak} />
      ) : null}
      {/* While the hand-in waits for the sign-in, its own notice says it. */}
      {offline && !(sending && putOff && error) ? (
        <OfflineNotice {...offline} putOff={putOff} timed={timed} sending={sending} />
      ) : null}
      <StaleNotice stale={stale} spoken={spoken} />
      {refused ? <RefusedNotice {...refused} /> : null}
      {error ? <SubmitErrorNotice {...submit} onSubmitAgain={onSubmitAgain} /> : null}
    </>
  );
}

function TimeWarningNotice({ early, speak }: { early: boolean; speak: boolean }) {
  const { t } = useTranslation('quiz-player');
  return (
    <Notification
      tone="warning"
      title={early ? t('player.timer.earlyTitle') : t('player.timer.warningTitle')}
      {...(speak ? null : { live: 'off' as const })}
    >
      {t('player.timer.warningText')}
    </Notification>
  );
}

function OfflineNotice(state: Parameters<typeof offlineTexts>[1]) {
  const { t } = useTranslation('quiz-player');
  const texts = offlineTexts(t, state);
  return (
    // polite, not an alert: the banner comes back with every retry and must not interrupt reading
    <Notification tone="warning" live="polite" title={texts.title}>
      {texts.text} {texts.late}
      {texts.pending}
    </Notification>
  );
}

function StaleNotice({ stale, spoken }: { stale: Stale; spoken: boolean }) {
  const { t } = useTranslation('quiz-player');
  return (
    <>
      {/* There before its text, so it is read out: a notice drawn anew is not. */}
      <p role="status" className={styles.visuallyHidden}>
        {spoken && stale === 'replaced' ? t('player.stale.replaced') : ''}
      </p>
      {stale ? (
        // A held press takes the focus to the notice, which is then not announced too. A key: a new one is a new notice.
        <div key={stale} id="quiz-stale" tabIndex={-1}>
          <Notification
            tone="info"
            title={t('player.stale.title')}
            {...(stale === 'held' || stale === 'replaced' ? FOCUSED : null)}
          >
            {staleText(t, stale)}
          </Notification>
        </div>
      ) : null}
    </>
  );
}

function RefusedNotice({ writeLimit, number }: { writeLimit: boolean; number: number }) {
  const { t } = useTranslation('quiz-player');
  return (
    <Notification tone="warning" title={t('player.save.failed')}>
      {writeLimit ? t('player.writeLimit') : t('player.refused', { n: number })}
    </Notification>
  );
}

function SubmitErrorNotice({ onSubmitAgain, ...state }: SubmitErrorState & { onSubmitAgain: () => void }) {
  const { t } = useTranslation('quiz-player');
  const problemText = useProblemText();
  return (
    <Notification
      tone="danger"
      title={submitErrorTitle(t, state)}
      action={
        state.sending ? undefined : (
          <Button id="quiz-submit-again" variant="secondary" onPress={onSubmitAgain}>
            {t('player.submit.again')}
          </Button>
        )
      }
    >
      {submitErrorText(t, problemText, state)}
    </Notification>
  );
}
