import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  createGroupJoinCode,
  deleteGroupJoinCode,
  type Group,
  type JoinCodeIssued,
  type JoinCodeState,
} from '@mish/api-client/courses';
import { unfinishedDates } from '@mish/access';
import { endOfLocalDay, startOfLocalDay, useFormat, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import type * as DialogEntry from '@mish/ui/dialog';
import { useIsOpen } from '@mish/ui/leave-guard';
import { LazySection, lazyRetry, noteFailedLoad, reportFailedPart } from '@mish/ui/notification';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from '../common/problem';
import { unanswered } from '../common/unanswered';
import { loadCodeDialog } from './loadCodeDialog';
import styles from './groups.module.css';

// The day fields load with the section's first render of the form (`date-field` is only ever a lazy chunk, nfr.md).
const DateField = lazyRetry(() => import('@mish/ui/date-field').then((m) => ({ default: m.DateField })));

const FROM_ID = 'group-code-from';
const TO_ID = 'group-code-to';
const GENERATE_ID = 'group-code-generate';

const DAY_MS = 86_400_000;
/** A local calendar day (YYYY-MM-DD) `days` from now. */
const dayFromNow = (days: number): string => new Date(Date.now() + days * DAY_MS).toLocaleDateString('sv-SE');

/** The code as it is read out and typed: two groups of four (the server ignores the hyphen). */
export const spacedCode = (code: string): string => `${code.slice(0, 4)}-${code.slice(4)}`;

/**
 * "Kód pro zápis" (R62): the state of the group's code (never the code itself, the server keeps only a hash), making a
 * new one with its validity and turning it off. The new code is shown once, in a dialog with "Zkopírovat kód" that a
 * press beside it does not close (#665); closing it drops the code. The new code replaces the previous one; the code
 * gives membership only, never access to a chapter.
 */
export function JoinCodeSection({
  group,
  onChanged,
  asking,
  onAtStake,
  dropRef,
}: {
  group: Group;
  onChanged: () => Promise<unknown>;
  /** The page asks whether to leave: the dialog of the code gives way to the question and comes back after it. */
  asking: boolean;
  /** A new code is asked for or on screen (or no longer): leaving would lose it. */
  onAtStake: (atStake: boolean) => void;
  /** Filled with what the page calls when the author leaves: the code is gone, its dialog does not come back. */
  dropRef: RefObject<(() => void) | null>;
}) {
  const { t } = useTranslation('groups');
  const format = useFormat();
  const problemText = useProblemText();
  const groupId = group.id ?? '';
  const state = group.joinCode ?? null;
  const [from, setFrom] = useState('');
  const [to, setTo] = useState(() => dayFromNow(30));
  const [problems, setProblems] = useState<{ to?: string; from?: string }>({});
  const [failure, setFailure] = useState('');
  /** #679: the first code of the group, its answer lost: the group read again tells whether it was made. */
  const [firstLost, setFirstLost] = useState(false);
  const [busy, setBusy] = useState(false);
  const [disabling, setDisabling] = useState(false);
  // When the page was opened: the state text compares the code's start with it (no clock read while rendering).
  const [openedAt] = useState(() => Date.now());
  const [issued, setIssued] = useState<JoinCodeIssued | null>(null);
  const [copyResult, setCopyResult] = useState('');
  const [dialogEntry, setDialogEntry] = useState<typeof DialogEntry | null>(null);
  const isOpen = useIsOpen();

  /** The request of a new code is on its way. */
  const [requesting, setRequesting] = useState(false);
  const atStake = requesting || issued !== null;
  useEffect(() => {
    onAtStake(atStake);
    return () => onAtStake(false);
  }, [atStake, onAtStake]);

  /** How many times the code was dropped: an answer asked for before the last one is not shown. */
  const dropsRef = useRef(0);
  useEffect(() => {
    dropRef.current = () => {
      dropsRef.current += 1;
      setIssued(null);
    };
    return () => {
      dropRef.current = null;
    };
  }, [dropRef]);

  // "Vypnout kód" leaves with the code: a keyboard that was on it goes to "Vygenerovat", one that moved on stays.
  const disabledRef = useRef(false);
  useEffect(() => {
    if (!disabledRef.current || state) return;
    disabledRef.current = false;
    if (!document.activeElement || document.activeElement === document.body)
      document.getElementById(GENERATE_ID)?.focus();
  }, [state]);

  const generate = async () => {
    const next: typeof problems = {};
    let validFrom: string | null = null;
    let validTo = '';
    try {
      if (from) validFrom = startOfLocalDay(from).toISOString();
    } catch {
      next.from = t('detail.code.invalid');
    }
    try {
      if (!to) next.to = t('detail.code.toRequired');
      else validTo = endOfLocalDay(to).toISOString();
    } catch {
      next.to = t('detail.code.invalid');
    }
    if (!next.from && !next.to && validFrom && validTo && validTo <= validFrom) next.to = t('detail.code.order');
    // A date begun and not finished reads as empty: "from now", or "no date" (#1070).
    const half = unfinishedDates([FROM_ID, TO_ID]);
    for (const field of half) next[field.id === FROM_ID ? 'from' : 'to'] = t('common:date.unfinished');
    setProblems(next);
    setFailure('');
    setFirstLost(false);
    if (Object.keys(next).length > 0) return half[0]?.focus();
    // Offline before anything is sent: nothing reaches the server.
    if (!navigator.onLine) return setFailure(t('detail.code.offline'));
    setBusy(true);
    // The new code kills the earlier one and is shown once: what shows it has to be here before it is asked for.
    try {
      setDialogEntry(await loadCodeDialog());
    } catch (error) {
      noteFailedLoad(error);
      reportFailedPart(error);
      setBusy(false);
      return setFailure(t('detail.code.notLoaded'));
    }
    // The page was left meanwhile: nothing is sent.
    if (!isOpen()) return;
    const drops = dropsRef.current;
    setRequesting(true);
    try {
      const result = await createGroupJoinCode(groupId, { ...(validFrom ? { validFrom } : {}), validTo });
      if (drops === dropsRef.current) setIssued(result);
      setRequesting(false);
      setCopyResult('');
      await onChanged();
    } catch (error) {
      setRequesting(false);
      if (!unanswered(error)) return setFailure(problemText(error));
      // #638: the server may have replaced the code all the same: an earlier one may be dead, and a new one has never
      // been shown. Only making another gives a code that is known to work.
      // One message, after the group is read: a first code then shows whether it was made.
      await onChanged();
      if (state) setFailure(t('detail.code.generateUnknown'));
      else setFirstLost(true);
    } finally {
      setBusy(false);
    }
  };

  /** The code is gone with its dialog; the keyboard goes back to the button that asked for it. */
  const closeIssued = () => {
    setIssued(null);
    requestAnimationFrame(() => document.getElementById(GENERATE_ID)?.focus());
  };

  const disable = async () => {
    setDisabling(true);
    setFailure('');
    setFirstLost(false);
    try {
      await deleteGroupJoinCode(groupId);
      disabledRef.current = true;
      showToast({ tone: 'success', title: t('detail.code.disableDone') });
      await onChanged();
    } catch (error) {
      setFailure(
        unanswered(error) ? `${t('detail.code.disableUnknown')}. ${t('left.checkState')}` : problemText(error),
      );
    } finally {
      setDisabling(false);
    }
  };

  const copy = async () => {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.code);
      setCopyResult(t('detail.code.copied'));
    } catch {
      // No clipboard permission (insecure context, denied): the code is on screen to be written down.
      setCopyResult(t('detail.code.copyFailed'));
    }
  };

  const stateText = (state: JoinCodeState | null) => {
    if (!state) return t('detail.code.none');
    const to = format.date(state.validTo);
    const fromText = state.validFrom ? format.date(state.validFrom) : null;
    if (state.active)
      return fromText ? t('detail.code.activeFrom', { from: fromText, to }) : t('detail.code.active', { to });
    if (state.validFrom && new Date(state.validFrom).getTime() > openedAt)
      return t('detail.code.notYet', { from: fromText ?? '', to });
    return t('detail.code.expired', { to });
  };

  const said = firstLost ? (state ? t('detail.code.firstMade') : t('detail.code.firstUnknown')) : failure;

  return (
    <section className={styles.card} aria-labelledby="group-code">
      <h2 id="group-code" className={styles.cardTitle}>
        {t('detail.code.title')}
      </h2>
      <p className={styles.muted}>{t('detail.code.intro')}</p>
      <div className={styles.codeState}>
        <p className={styles.codeText}>{stateText(state)}</p>
        {state ? (
          <Button variant="secondary" isPending={disabling} onPress={() => void disable()}>
            {t('detail.code.disable')}
          </Button>
        ) : null}
      </div>

      <form
        className={styles.form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void generate();
        }}
      >
        <LazySection fallback={<div role="status">…</div>}>
          <div className={styles.dates}>
            <DateField
              id={FROM_ID}
              label={t('detail.code.from')}
              value={from}
              onChange={setFrom}
              {...(problems.from ? { errorMessage: problems.from } : {})}
            />
            <DateField
              id={TO_ID}
              label={t('detail.code.to')}
              value={to}
              onChange={setTo}
              isRequired
              min={dayFromNow(0)}
              max={dayFromNow(365)}
              description={t('detail.code.toHelp')}
              {...(problems.to ? { errorMessage: problems.to } : {})}
            />
          </div>
        </LazySection>
        {said ? (
          <p role="alert" className={styles.error}>
            {said}
          </p>
        ) : null}
        <div className={styles.actions}>
          <Button
            variant="secondary"
            id={GENERATE_ID}
            type="submit"
            isPending={busy}
            pendingLabel={t('detail.code.generatePending')}
          >
            {t('detail.code.generate')}
          </Button>
        </div>
      </form>

      {issued && dialogEntry && !asking ? (
        <dialogEntry.Dialog
          isOpen
          onOpenChange={(open) => !open && closeIssued()}
          // Not closed by a press beside it: the code would be lost for good.
          role="alertdialog"
          title={t('detail.code.issuedTitle')}
          closeLabel={t('detail.code.closeLabel')}
          actions={() => (
            <>
              <Button variant="secondary" onPress={closeIssued}>
                {t('detail.code.done')}
              </Button>
              <Button variant="secondary" onPress={() => void copy()}>
                {t('detail.code.copy')}
              </Button>
            </>
          )}
        >
          <p>{t('detail.code.issuedText')}</p>
          {/* A paragraph: read with the sentences when the dialog opens. */}
          <p className={styles.issued}>
            <span className={styles.code}>{spacedCode(issued.code)}</span>
          </p>
          <p className={styles.muted}>{stateText(issued)}</p>
          <p role="status" className={styles.copied}>
            {copyResult}
          </p>
        </dialogEntry.Dialog>
      ) : null}
    </section>
  );
}
