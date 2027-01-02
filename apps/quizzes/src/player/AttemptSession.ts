// The running attempt as a state machine, next to the countdown and the saver it owns: what the page is doing with the
// attempt is one of the phases below, and every change of phase is made here. Without React and the DOM: the page reads
// it by `subscribe` / `getSnapshot`, tells it what happened (a press, the connection, the sign-in) and gives it its timers
// and where the attempt is read from, so the rules and the races between them are tested alone.
import { ApiError } from '@mish/api-client';
import { isEmptyAnswer } from '@mish/quiz-core';
import type { Attempt } from '@mish/api-client/assessment';
import type { SignOutCheck } from '@mish/ui/leave-guard';
import { AUTO_SUBMIT_AT_SECONDS, Countdown } from './countdown';
import type { Ending, LostReason } from './EndingDialog';
import { isExpired, notCounted, type AttemptQueue, type QueuedAnswers } from './localQueue';
import { loginPutOff } from './loginPutOff';
import type { Stale } from './noticeTexts';
import { isSignedOut } from './problem';
import { AnswerSaver } from './saves';
import type { AttemptSource } from './source';
import { leftPages, pendingPresses, Submission, type SubmissionPage, type SubmissionState } from './submission';

/** How often the warning and the automatic submission are checked (~1 s); the timer ticks on its own (#450). */
export const TICK_MS = 1000;
/** At most one time check with the server per this interval when the page comes back (focus, visible again). */
export const RESYNC_MIN_MS = 5000;
/** The longest a press of "Odevzdat" waits for the server's stored answers before it hands in (#716). */
export const READ_BEFORE_HAND_IN_MS = 3000;

/** What to say about a submission whose page is gone; `withdraw` takes back what was said. */
export type LeftSubmission =
  /** `timeUp`: the time of the attempt is over, so nothing is said about it running. */
  | { kind: 'refused'; timeUp: boolean }
  | { kind: 'unanswered' }
  | { kind: 'closed' }
  | { kind: 'withdraw' }
  | { kind: 'uncounted'; numbers: number[] };

/** The latest try to hand in did not succeed. `unsure`: the server may hold a submission (submission.ts). */
export interface SubmitProblem {
  error: unknown;
  unsure: boolean;
}

export type AttemptPhase =
  /** The student answers; `problem`: the last hand-in failed and waits for another press. */
  | { kind: 'answering'; problem: SubmitProblem | null }
  /** Handing in was pressed: the server is asked what it holds first (#716). */
  | { kind: 'reading' }
  /** The one submission is on its way, pressed or automatic (ASM-013); `problem`: a try failed and it goes again. */
  | { kind: 'submitting'; submission: Submission; problem: SubmitProblem | null }
  /**
   * Nothing more is sent, counted or asked. `ending`: the dialog that says so; none when the page goes to the result.
   * `sending`: closed under a press that was still reading, whose button goes on saying that it sends.
   */
  | { kind: 'ended'; ending: Ending | null; sending: boolean };

export interface AttemptSnapshot {
  phase: AttemptPhase;
  /** As last read from the server. */
  attempt: Attempt;
  /** The step on screen; the number of questions is the summary. */
  step: number;
  /** Answers of another window are shown (#716). */
  stale: Stale;
  /** That notice changed without a press while the focus was elsewhere: a change of a held one is read out. */
  spoken: boolean;
  /** The last answer the server refused. */
  refused: { writeLimit: boolean; number: number } | null;
  /** Goes up when the keyboard belongs on the notice about the other window. */
  toNotice: number;
  /** Goes up when a hand-in failed: the keyboard belongs on the button that tries again, unless it is elsewhere. */
  toSubmit: number;
}

/** Whether the page says that the quiz is being handed in. */
export const isSending = (phase: AttemptPhase): boolean =>
  phase.kind === 'reading' || phase.kind === 'submitting' || (phase.kind === 'ended' && phase.sending);

export const problemOf = (phase: AttemptPhase): SubmitProblem | null =>
  phase.kind === 'answering' || phase.kind === 'submitting' ? phase.problem : null;

/** What the session says to its page, also once the page is gone. */
export interface SessionHandlers {
  /** Go to the result. */
  onResult: (resultId: string) => void;
  /** A submission the student left did not simply succeed (a success goes to `onResult`). */
  onLeft: (message: LeftSubmission) => void;
  /** A minute is left (ASM-011). */
  /** `early`: the five minute notice (ASM-098), else the last minute (ASM-011). */
  onWarning: (early: boolean) => void;
}

/** Runs `fn` after (or every) `ms`; returns what cancels it. */
type Timer = (fn: () => void, ms: number) => () => void;

export interface SessionOptions extends SessionHandlers {
  attempt: Attempt;
  source: AttemptSource;
  /** R65: the local queue of this attempt (none without IndexedDB or a user). */
  queue: AttemptQueue | null;
  /** R65: answers found in the local queue when the attempt was opened (sent again, ASM-062). */
  queued: QueuedAnswers | undefined;
  signedIn: boolean;
  /** The page's monotonic clock in ms. */
  now: () => number;
  after: Timer;
  every: Timer;
  /** The page can be seen. */
  visible: () => boolean;
  /** The keyboard is on the notice about the other window. */
  noticeFocused: () => boolean;
  /** Calls back when signing out asks what would be lost (NAV-006); returns what ends it. */
  onSignOutCheck: (check: (found: SignOutCheck) => void) => () => void;
}

/** A closed attempt's state as the reason its missing answers are missing (EndingDialog). */
export const reasonOf = (state: Attempt['state']): LostReason => (state === 'submitted' ? 'elsewhere' : 'time');

/** The notice after a read no press asked for; a stronger one already shown stays. */
const afterRead = (shown: Stale, gaveWay: boolean): Stale => {
  if (!gaveWay) return shown || 'loaded';
  return shown === 'held' || shown === 'replaced' ? 'replaced' : 'gaveWay';
};

/** The notice once the quiz is handed in: that it was not, no longer holds. */
const afterHandIn = (shown: Stale): Stale => (shown === 'held' ? 'loaded' : shown === 'replaced' ? 'gaveWay' : shown);

/** The index of the first question with no answer on the server or waiting in this browser; none: the summary's. */
function firstUnanswered(attempt: Attempt, queued: QueuedAnswers | undefined): number {
  const saved = new Map(attempt.savedAnswers.map((s) => [s.questionId, s.answer]));
  const index = attempt.questions.findIndex((q) => {
    const answer = queued?.[q.questionId]?.answer ?? saved.get(q.questionId);
    return answer === undefined || isEmptyAnswer(answer);
  });
  return index < 0 ? attempt.questions.length : index;
}

export class AttemptSession {
  readonly saver: AnswerSaver;
  readonly countdown: Countdown;
  /** The attempt as it was opened. */
  private readonly initial: Attempt;
  private readonly source: AttemptSource;
  private readonly queue: AttemptQueue | null;
  private snapshot: AttemptSnapshot;
  private readonly listeners = new Set<() => void>();
  private handlers: SessionHandlers;
  /** The student has left the page. What is on its way goes on, and its end is said in a message. */
  private left = false;
  private restored = false;
  /** A newer page of the attempt has taken over what this one held, and says what becomes of it. */
  private retired = false;
  /** It is known, and said, which of the answers were counted: nothing of them waits for the next visit. */
  private settled = false;
  private signedIn: boolean;
  /**
   * A press whose read has not ended. When the time ends or the attempt closes first, the phase `reading` is over before
   * it, and what it then finds decides nothing.
   */
  private press: AbortController | null = null;
  /** What the last try that said so left behind: the server may hold a submission. */
  private unsure = false;
  /** Count the reads that replaced the answers, and those under which a change gave way: a press compares them. */
  private swaps = 0;
  private drops = 0;
  /** When the server was last asked on coming back; never = the first check always goes. */
  private lastCheck = Number.NEGATIVE_INFINITY;
  /** serverNow − Date.now() as the attempt was read: the deadline is the server's. */
  private readonly skewMs: number;
  private stopTicks: (() => void) | null = null;
  private stopSignOutCheck: (() => void) | null = null;
  /** This page as its submission sees it. */
  private readonly page: SubmissionPage;

  /** Nothing happens before `start`: React may make a session it never shows. */
  constructor(private readonly options: SessionOptions) {
    const { attempt, source, queue, queued } = options;
    this.initial = attempt;
    this.source = source;
    this.queue = queue;
    this.handlers = options;
    this.signedIn = options.signedIn;
    this.skewMs = Date.parse(attempt.serverNow) - Date.now();
    this.snapshot = {
      phase: { kind: 'answering', problem: null },
      attempt,
      // #1057: a quiz continued later opens at the first question without an answer, on the summary when all have one.
      step: firstUnanswered(attempt, queued),
      stale: false,
      spoken: false,
      refused: null,
      toNotice: 0,
      toSubmit: 0,
    };
    this.countdown = new Countdown(attempt, options.now());
    this.saver = new AnswerSaver(attempt.savedAnswers, {
      send: (questionId, body) =>
        loginPutOff()
          ? // As the refused request would end: the saver tries again.
            Promise.reject(new ApiError({ type: 'about:blank', title: '', status: 401, code: 'UNAUTHENTICATED' }))
          : source.save(questionId, body),
      persist: (pending) => queue?.write(pending),
      schedule: options.after,
    });
    // Before the page is shown: a 409 handled with no handlers would stop saving and show no dialog.
    this.saver.setEvents({
      onTiming: (timing) => {
        this.countdown.sync(timing, options.now());
        queue?.setTiming(timing.deadline, timing.serverNow);
      },
      onClosed: (resultId) => this.savedClosed(resultId),
      onStale: () => this.reload(),
      canReplace: () => !this.finished,
      onReplaced: () => {
        // As a reload that dropped a change: a press that is waiting hands nothing in under it.
        this.drops += 1;
        this.swaps += 1;
        this.noteRead(true);
      },
      onRefused: (_error, writeLimit, questionId) => {
        const question = this.snapshot.attempt.questions.find((q) => q.questionId === questionId);
        this.set({ refused: { writeLimit, number: question?.number ?? 0 } });
      },
      onChange: () => this.set({}),
    });
    this.page = {
      show: (state) => this.show(state),
      left: (state) => this.sayLeft(state),
      saver: this.saver,
      timeUp: () => this.timeUp(),
    };
  }

  // What the page reads.

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** The same object until something changes; a change of the saver counts. */
  readonly getSnapshot = (): AttemptSnapshot => this.snapshot;

  /** The page's latest handlers; the last ones stay once it is gone. */
  setHandlers(handlers: SessionHandlers): void {
    this.handlers = handlers;
  }

  /** Leaving the site now may lose answers (the queue is a backup, R65). */
  get losesOnUnload(): boolean {
    return !this.finished && !this.source.trial && this.saver.pending;
  }

  private set(change: Partial<AttemptSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...change };
    for (const listener of [...this.listeners]) listener();
  }

  /** Handed in or over: the one guard against a second submission, pressed or automatic (ASM-013). */
  private get finished(): boolean {
    const { kind } = this.snapshot.phase;
    return kind === 'submitting' || kind === 'ended';
  }

  private get ended(): boolean {
    return this.snapshot.phase.kind === 'ended';
  }

  // The page comes and goes.

  /** The page shows the attempt. Also after a `stop` (StrictMode runs an effect twice). */
  start(): void {
    this.left = false;
    // R65, ASM-062: the answers of the local queue go again once (replays carry their own clientSeq; the server keeps
    // only newer ones) – before the first tick, so an automatic submission at once (time already up) carries them.
    if (!this.restored) {
      this.restored = true;
      if (this.options.queued) this.saver.restore(this.options.queued);
    }
    // A submission still on its way from an earlier visit goes on here.
    const earlier = Submission.running(this.initial.attemptId);
    if (earlier) this.join(earlier);
    // A trial has no attempt that signing out could lose. Before the first tick too: what an earlier page still holds
    // goes with an automatic submission at once.
    if (!this.source.trial) this.speakForAttempt();
    if (this.countdown.hasLimit) {
      this.tick();
      this.stopTicks = this.options.every(() => this.tick(), TICK_MS);
    }
    this.lastCheck = Number.NEGATIVE_INFINITY;
  }

  /**
   * The student leaves the page. Saves go on: leaving the player inside the app fires no beforeunload, so the retries in
   * memory still deliver the answers once the network is back. A submission goes on too and says its end in a message.
   */
  stop(): void {
    this.left = true;
    const { phase } = this.snapshot;
    if (phase.kind === 'submitting') phase.submission.detach(this.page);
    this.stopTicks?.();
    this.stopTicks = null;
    if (this.source.trial) return;
    // Answers the server does not have go with the sign-out, also once the student has left the page: the session
    // speaks for them until the attempt is opened again.
    if (this.settled || !this.unsent) return this.silence();
    leftPages.set(this.initial.attemptId, {
      quizId: this.initial.quizId,
      saver: this.saver,
      retire: () => {
        this.retired = true;
        this.saver.stop();
        this.end(null);
        this.silence();
      },
    });
  }

  /** One voice per attempt: what an earlier page still holds is taken over, and it speaks no more. */
  private speakForAttempt(): void {
    const { attemptId } = this.initial;
    const earlier = leftPages.get(attemptId);
    if (earlier && earlier.saver !== this.saver) {
      this.saver.restore(earlier.saver.pendingQueue());
      earlier.retire();
    }
    leftPages.delete(attemptId);
    this.stopSignOutCheck ??= this.options.onSignOutCheck((found) => this.signOutCheck(found));
  }

  private settle(): void {
    this.settled = true;
    if (!this.left) return;
    if (leftPages.get(this.initial.attemptId)?.saver === this.saver) leftPages.delete(this.initial.attemptId);
    this.silence();
  }

  private silence(): void {
    this.stopSignOutCheck?.();
    this.stopSignOutCheck = null;
  }

  private get unsent(): boolean {
    return this.saver.unsaved().length > 0;
  }

  /** Signing out asks about an attempt that is not submitted (NAV-006). */
  private signOutCheck(found: SignOutCheck): void {
    if (this.ended || (this.left && !this.unsent)) return;
    const now = Date.now();
    const { deadline } = this.initial;
    // The server would take them no more.
    if (this.left && isExpired({ deadline, skewMs: this.skewMs, updatedAt: now }, now)) return;
    const running = this.countdown.hasLimit && !(deadline !== null && Date.parse(deadline) < now + this.skewMs);
    // The session may end next: a press still waiting for its read hands in now (#716).
    this.press?.abort();
    found.attempt = {
      unsent: this.unsent || found.attempt?.unsent === true,
      timed: running || found.attempt?.timed === true,
    };
  }

  // What the page tells.

  goTo(step: number): void {
    if (step !== this.snapshot.step) this.set({ step });
  }

  /** The window was left or the connection lost: the next check on coming back is not held back. */
  away(): void {
    this.lastCheck = Number.NEGATIVE_INFINITY;
  }

  /**
   * Back from a hidden tab or a sleeping laptop: timers were throttled and the monotonic clock may have stood still, so
   * the server is asked how much is left (and whether the attempt is still open) instead of trusting the count.
   */
  returned(): void {
    // A submission in flight decides the end itself (its result, or 409 closed); a check now could find the attempt
    // already submitted and flash the "closed" dialog before the result page.
    if (this.finished || !this.options.visible()) return;
    // A press is asking already, and decides with what it reads (#716).
    if (this.press || loginPutOff()) return;
    const at = this.options.now();
    if (at - this.lastCheck < RESYNC_MIN_MS) return;
    this.lastCheck = at;
    void this.source.read().then(
      (fresh) => {
        if (this.finished) return;
        if (fresh.state !== 'in-progress') return this.close(fresh.resultId ?? undefined, fresh);
        this.countdown.sync(fresh, this.options.now());
        // #716: another window may have answered meanwhile.
        const adopted = !this.press && this.saver.adopt(fresh.savedAnswers);
        if (adopted) this.noteRead(adopted === 'replaced');
        else this.set({ spoken: false }); // also so that the timer shows the server's time at once
      },
      // eslint-disable-next-line mish/no-dropped-rejection -- a failed re-check is repeated at the next one
      () => undefined,
    );
  }

  /** Back online, waiting saves go at once (R65); a waiting submission hears it by itself. */
  online(): void {
    this.away();
    this.returned();
    if (!this.ended) this.saver.retryNow();
  }

  /** Signed in again: what waited goes at once. */
  setSignedIn(signedIn: boolean): void {
    const back = signedIn && !this.signedIn;
    this.signedIn = signedIn;
    if (!back || this.ended) return;
    // A waiting hand-in carries the answers; a save beside it could find the attempt closed.
    const submission = Submission.running(this.initial.attemptId);
    if (submission) submission.retryNow();
    else this.saver.retryNow();
  }

  // Handing in.

  /**
   * A press hands in only what was seen (#716): answers another window stored meanwhile are shown first. A read that
   * fails or takes long changes nothing – the submission says what is wrong.
   */
  async handIn(): Promise<void> {
    if (this.finished || this.press) return;
    const { quizId } = this.initial;
    const press = new AbortController();
    this.press = press;
    pendingPresses.set(quizId, press);
    const { swaps, drops } = this;
    this.set({ phase: { kind: 'reading' } });
    const cancelLimit = this.options.after(() => press.abort(), READ_BEFORE_HAND_IN_MS);
    let readError: unknown;
    // Raced with the abort: also a request still waiting for its token holds nothing back.
    const fresh = await Promise.race([
      this.source.read({ signal: press.signal }).catch((error: unknown) => {
        readError = error;
        return null;
      }),
      new Promise<null>((resolve) => press.signal.addEventListener('abort', () => resolve(null))),
    ]);
    cancelLimit();
    this.press = null;
    if (pendingPresses.get(quizId) === press) pendingPresses.delete(quizId);
    // The student opened the attempt again meanwhile: that page decides. Or the time ended and the quiz was handed in:
    // also when that was refused, only a new press sends again.
    if (press.signal.reason === 'dropped' || press.signal.reason === 'overtaken') return;
    // The end of the time, or a save that found the attempt closed, came first.
    if (this.finished) return;
    const adopted = fresh?.state === 'in-progress' && this.saver.adopt(fresh.savedAnswers);
    if (adopted || this.swaps !== swaps) return this.hold(adopted === 'replaced' || this.drops !== drops);
    // The re-login was closed on the read: a submission now would open it again. With time left nothing is sent by
    // itself, so the page says to press again.
    if (loginPutOff() && isSignedOut(readError)) {
      this.failed(readError);
      if (this.left) this.handlers.onLeft({ kind: 'refused', timeUp: false });
      return;
    }
    const submission = this.submit(false);
    // Left while the server was asked: the outcome is said in a message.
    if (this.left) submission?.detach(this.page);
  }

  /** Not handed in: the answers of another window are to be seen first. `gaveWay`: a change went with them. */
  private hold(gaveWay: boolean): void {
    this.set({
      phase: { kind: 'answering', problem: problemOf(this.snapshot.phase) },
      stale: gaveWay ? 'replaced' : 'held',
      spoken: false,
      toNotice: this.snapshot.toNotice + 1,
    });
    if (this.left) this.handlers.onLeft({ kind: 'refused', timeUp: false });
  }

  /** ASM-022: nothing is lost, the player is enabled again and the student sends again. */
  private failed(error: unknown): void {
    this.set({
      phase: { kind: 'answering', problem: { error, unsure: this.unsure } },
      toSubmit: this.snapshot.toSubmit + 1,
    });
  }

  private submit(auto: boolean): Submission | undefined {
    if (this.finished) return undefined;
    this.press?.abort('overtaken');
    this.set({ stale: afterHandIn(this.snapshot.stale) });
    const submission = Submission.create(this.initial.attemptId, auto, this.source.submit);
    this.join(submission);
    return submission;
  }

  private join(submission: Submission): void {
    this.set({ phase: { kind: 'submitting', submission, problem: null } });
    // What was said about an earlier try does not hold any more: the page shows this one.
    this.handlers.onLeft({ kind: 'withdraw' });
    submission.attach(this.page);
    submission.start();
  }

  /** The submission's state while the page is here. */
  private show(state: SubmissionState): void {
    switch (state.kind) {
      case 'sending':
        return this.trying(null);
      case 'retrying':
        this.unsure = state.unsure;
        return this.trying({ error: state.error, unsure: state.unsure });
      case 'failed':
        // A session that ended (no outcome) says nothing about a try that got no answer before it.
        if (state.outcome) this.unsure = state.outcome === 'unanswered';
        this.failed(state.error);
        return this.flushStep();
      case 'closed':
        // Closed in the meantime: its result exists (the server names it, or the attempt does).
        return this.close(state.resultId);
      case 'stored': {
        const { result, auto } = state;
        this.saver.stop();
        this.settle();
        void this.queue?.clear();
        const uncounted = this.uncountedOf(state);
        // Another window had handed it in: the result is not of what was written here.
        if (result.completion !== 'expired' && uncounted.length > 0)
          return this.end({ kind: 'closed', resultId: result.id, uncounted, reason: 'elsewhere' });
        if (auto || result.completion === 'expired') return this.end(this.timeUpEnding(result.id, uncounted));
        this.end(null);
        if (result.id) this.handlers.onResult(result.id);
      }
    }
  }

  private trying(problem: SubmitProblem | null): void {
    const { phase } = this.snapshot;
    if (phase.kind === 'submitting') this.set({ phase: { ...phase, problem } });
  }

  /** The same, once the page is gone: a message says it. After a failure nothing is handed in from here any more. */
  private sayLeft(state: SubmissionState): void {
    // The newer page has said what became of the answers; only a success is news.
    const tell = (message: LeftSubmission) => (this.retired ? undefined : this.handlers.onLeft(message));
    switch (state.kind) {
      case 'sending':
        return;
      case 'retrying':
        return tell({ kind: 'unanswered' });
      case 'failed':
        // With the session over, what was said stays and nothing more is sent.
        if (!state.outcome) return;
        this.flushStep();
        return tell(
          state.outcome === 'unanswered' ? { kind: 'unanswered' } : { kind: 'refused', timeUp: this.timeUp() },
        );
      case 'closed':
        this.saver.stop();
        this.end(null);
        // The local record of a closed attempt stays: the next visit says which answers were not counted.
        this.queue?.markClosed();
        return tell({ kind: 'closed' });
      case 'stored': {
        this.saver.stop();
        this.end(null);
        void this.queue?.clear();
        this.settle();
        const numbers = this.uncountedOf(state);
        if (numbers.length > 0) tell({ kind: 'uncounted', numbers });
        else if (state.result.id) this.handlers.onResult(state.result.id);
      }
    }
  }

  /** A draft on the question shown (an open answer being typed) is saved after a failed submission. */
  private flushStep(): void {
    const shown = this.initial.questions[this.snapshot.step];
    if (shown) this.saver.flush(shown.questionId);
  }

  // The time.

  private timeUp(): boolean {
    const left = this.countdown.left(this.options.now());
    return left !== null && left <= AUTO_SUBMIT_AT_SECONDS;
  }

  /** The notice five minutes before (ASM-098), the warning a minute before (ASM-011) and the automatic submission (ASM-013). Changes nothing else (#450). */
  private tick(): void {
    if (this.ended) return;
    const at = this.options.now();
    if (this.countdown.takeEarlyWarning(at, this.initial.timeLimit)) this.handlers.onWarning(true);
    if (this.countdown.takeWarning(at)) this.handlers.onWarning(false);
    if (this.countdown.takeExpiry(at)) this.submit(true);
  }

  // The other window, and the end.

  /** After a read no press asked for. A notice with the focus is drawn anew when it changes: the focus goes with it. */
  private noteRead(gaveWay: boolean): void {
    const onNotice = this.options.noticeFocused();
    const { stale, toNotice } = this.snapshot;
    this.set({
      stale: afterRead(stale, gaveWay),
      spoken: gaveWay && !onNotice,
      toNotice: onNotice ? toNotice + 1 : toNotice,
    });
  }

  /** Another tab saved a newer answer: the server's attempt (answers, time) is taken and goes on from its savedSeq. */
  private reload(): void {
    void this.source.read().then(
      (fresh) => {
        if (this.finished) return;
        if (fresh.state !== 'in-progress') return this.close(fresh.resultId ?? undefined, fresh);
        const gaveWay = this.saver.reset(fresh.savedAnswers);
        if (gaveWay) this.drops += 1;
        this.swaps += 1;
        this.countdown.sync(fresh, this.options.now());
        this.set({ attempt: fresh });
        this.noteRead(gaveWay);
      },
      // The newer answer normally came with the answer to the save (`storedAnswer`); the next re-check on focus or
      // `online`, or the hand-in, reads the rest.
      // eslint-disable-next-line mish/no-dropped-rejection -- see above
      () => undefined,
    );
  }

  /** A save was refused because the attempt is closed. */
  private savedClosed(resultId: string | undefined): void {
    const { phase } = this.snapshot;
    // The page's own submission may have closed the attempt itself; a read for the dialog now could land after its
    // result and replace "Čas vypršel" with "closed" (#338).
    if (phase.kind === 'submitting') return phase.submission.noteClosed(resultId);
    this.close(resultId);
  }

  private end(ending: Ending | null): void {
    this.set({ phase: { kind: 'ended', ending, sending: this.snapshot.phase.kind === 'reading' } });
  }

  /**
   * The attempt closed without this page's submission (409 ATTEMPT_CLOSED, or a read found it closed): the end dialog,
   * and which local answers the server does not hold (ASM-063) – from the closed attempt's saved answers, read now if
   * not given; `submitted` = another tab submitted it, so time is not the reason. The local record goes once that is
   * known; if the read fails it stays and the next visit says it. A page that was left says it in a message.
   */
  private close(resultId: string | undefined, closed?: Pick<Attempt, 'state' | 'savedAnswers'>): void {
    this.saver.stop();
    if (!this.left) this.handlers.onLeft({ kind: 'withdraw' });
    const local = this.saver.unsaved();
    this.end({ kind: 'closed', resultId });
    if (local.length === 0) return void this.queue?.clear();
    this.queue?.markClosed();
    const finish = ({ state, savedAnswers }: Pick<Attempt, 'state' | 'savedAnswers'>) => {
      const { phase } = this.snapshot;
      if (phase.kind !== 'ended' || this.retired) return;
      void this.queue?.clear();
      const uncounted = this.numbersOf(notCounted(local, savedAnswers));
      this.settle();
      if (this.left && uncounted.length > 0) this.handlers.onLeft({ kind: 'uncounted', numbers: uncounted });
      this.set({ phase: { ...phase, ending: { kind: 'closed', resultId, uncounted, reason: reasonOf(state) } } });
    };
    if (closed) return finish(closed);
    void this.source.read().then(
      (fresh) => (fresh.state === 'in-progress' ? undefined : finish(fresh)),
      // eslint-disable-next-line mish/no-dropped-rejection -- a local record, if this browser keeps one, stays for the next visit
      () => undefined,
    );
  }

  /** Question numbers of question ids, in the attempt's order. */
  private numbersOf(questionIds: readonly string[]): number[] {
    return this.initial.questions.filter((q) => questionIds.includes(q.questionId)).map((q) => q.number);
  }

  /** The sent answers the result does not hold: the server says it; else a late submission's are compared (ASM-063). */
  private uncountedOf({ result, answers }: Extract<SubmissionState, { kind: 'stored' }>): number[] {
    if (result.notCounted) return this.numbersOf(result.notCounted);
    return result.completion === 'expired' ? this.numbersOf(notCounted(answers, result.items)) : [];
  }

  /**
   * The time is up. An answer the server had refused went with no submission, so it is named as well: the dialog says
   * that everything was included only when it was.
   */
  private timeUpEnding(resultId: string | undefined, late: number[]): Ending {
    const { questions } = this.initial;
    const refused = questions.filter((q) => this.saver.isRefused(q.questionId)).map((q) => q.number);
    const uncounted = questions.map((q) => q.number).filter((n) => late.includes(n) || refused.includes(n));
    return { kind: 'expired', resultId, uncounted, reason: late.length > 0 ? 'time' : 'refused' };
  }
}
