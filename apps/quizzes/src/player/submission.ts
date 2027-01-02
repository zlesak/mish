// One submission of an attempt, from the press (or the end of the time) to its outcome. It lives outside the page: it goes
// on after the student leaves, and a page that comes back joins it instead of sending a second one. Its states go to the
// attached page: `show` while it is on screen, `left` (which says them in a message) once it is gone. A change of the
// signed-in person replaces the whole page (@mish/auth), so nothing here asks who is signed in; only whether the user
// has put signing in off.
import { failureOutcome, isApiError } from '@mish/api-client';
import { createIdempotencyKey } from '@mish/api-client/idempotency';
import type { AttemptSubmit } from '@mish/api-client/assessment';
import { apiSource, type AttemptSource, type SubmitResult } from './source';
import { loginPutOff } from './loginPutOff';
import { isTransient, retryDelay, type AnswerSaver } from './saves';

export type SubmissionState =
  | { kind: 'sending' }
  /** The time is up and a try failed: it is sent again until the server answers. */
  /** `unsure`: a try got no answer, so the server may hold the submission, whatever the latest one was told. */
  | { kind: 'retrying'; error: unknown; unsure: boolean }
  | { kind: 'stored'; result: SubmitResult; answers: AttemptSubmit['answers']; auto: boolean }
  | { kind: 'closed'; resultId: string | undefined }
  /**
   * `outcome`: 'refused' = nothing is handed in; null = the session ended. 'unanswered' = the server may hold the
   * submission: this try had no answer, or an earlier one had none and this one was refused.
   */
  | { kind: 'failed'; error: unknown; outcome: 'refused' | 'unanswered' | null };

/** The page of the attempt. */
export interface SubmissionPage {
  show(state: SubmissionState): void;
  /** The same, once the page is gone. */
  left(state: SubmissionState): void;
  /** The page's answers: what the server has not confirmed goes with the submission. */
  saver: AnswerSaver;
  /** The time is up, so a failed try is repeated. */
  timeUp(): boolean;
}

/**
 * A page of an attempt that was left with answers the server does not have: it goes on sending them and speaks for them
 * to the sign-out, until the attempt is opened again and the newer page takes them over (one voice per attempt), or until
 * it is said which of them were not counted.
 */
export const leftPages = new Map<string, { quizId: string; saver: AnswerSaver; retire: () => void }>();

/**
 * Presses of "Odevzdat" still waiting for their read before there is a submission (AttemptSession), by quiz. The attempt's
 * page opened again drops the press: nothing is handed in under it (#716).
 */
export const pendingPresses = new Map<string, AbortController>();

const running = new Map<string, Submission>();
/** The end of the last submission of an attempt, also once it has come. */
const ends = new Map<string, Promise<void>>();
/** Attempts with a try that got no answer: the server may hold it, whatever a later try is told. */
const unanswered = new Set<string>();

export class Submission {
  private state: SubmissionState = { kind: 'sending' };
  /** The last page attached, and whether it is still there. */
  private page: SubmissionPage | null = null;
  private here = false;
  private started = false;
  private saidRetrying = false;
  private closed: { resultId: string | undefined } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private retry: (() => void) | null = null;
  private readonly key = createIdempotencyKey();
  private ended: () => void = () => undefined;

  private constructor(
    private readonly attemptId: string,
    private readonly auto: boolean,
    private readonly submit: AttemptSource['submit'],
  ) {}

  static running(attemptId: string): Submission | undefined {
    return running.get(attemptId);
  }

  /** Resolves once the last submission of the attempt is over; undefined when there was none on this page. */
  static ending(attemptId: string): Promise<void> | undefined {
    return ends.get(attemptId);
  }

  /** A new one, sent by `start`. A page joins a running one as it opens, so there is never a second beside it. */
  static create(attemptId: string, auto: boolean, submit = apiSource(attemptId).submit): Submission {
    const submission = new Submission(attemptId, auto, submit);
    running.set(attemptId, submission);
    ends.set(attemptId, new Promise((resolve) => (submission.ended = resolve)));
    return submission;
  }

  attach(page: SubmissionPage): void {
    // A page that came back takes over what the earlier one still holds; the newer answer of a question wins.
    if (this.page && this.page !== page) page.saver.restore(this.page.saver.pendingQueue());
    this.page = page;
    this.here = true;
    this.saidRetrying = false;
    page.show(this.state);
  }

  detach(page: SubmissionPage): void {
    if (this.page !== page || !this.here) return;
    this.here = false;
    if (this.state.kind !== 'retrying' || running.get(this.attemptId) !== this) return;
    const { error } = this.state;
    if (failureOutcome(error)) this.publish(this.state);
    // The session is over while the next try waits: there is none. A try on its way decides by itself.
    else if (this.timer) this.end({ kind: 'failed', error, outcome: null });
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    void this.send(0);
  }

  /** Sends the scheduled try now. */
  retryNow(): void {
    this.retry?.();
  }

  /** A save found the attempt closed while this submission was on its way. */
  noteClosed(resultId: string | undefined): void {
    this.closed = { resultId };
  }

  private publish(state: SubmissionState): void {
    this.state = state;
    if (this.here) return this.page?.show(state);
    if (state.kind === 'retrying') {
      if (this.saidRetrying) return;
      this.saidRetrying = true;
    }
    this.page?.left(state);
  }

  private end(state: SubmissionState): void {
    this.drop();
    if (state.kind === 'stored' || state.kind === 'closed') unanswered.delete(this.attemptId);
    this.publish(state);
    this.ended();
  }

  /** Ends the waiting for a next try. */
  private drop(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.retry) window.removeEventListener('online', this.retry);
    this.timer = null;
    this.retry = null;
    running.delete(this.attemptId);
  }

  private async send(tries: number): Promise<void> {
    const answers = this.page?.saver.unsaved() ?? [];
    try {
      // The same key for the same body: a changed one would be refused as IDEMPOTENCY_KEY_MISMATCH.
      const result = await this.submit({ answers }, { headers: { 'Idempotency-Key': this.key.keyFor(answers) } });
      this.end({ kind: 'stored', result, answers, auto: this.auto });
    } catch (error) {
      if (isApiError(error) && error.status === 409) {
        const resultId = error.params?.['resultId'];
        return this.end({ kind: 'closed', resultId: typeof resultId === 'string' ? resultId : undefined });
      }
      const outcome = failureOutcome(error);
      if (outcome === 'unanswered') unanswered.add(this.attemptId);
      // The time is up: keep trying, in memory, until the server answers – otherwise it closes the attempt from the
      // saved answers only. After the student left, the end of the session ends the tries.
      if (this.page?.timeUp() && isTransient(error) && (this.here || outcome)) return this.wait(tries, error);
      this.end(this.verdict(error, outcome));
    }
  }

  private wait(tries: number, error: unknown): void {
    const again = () => {
      if (this.timer) clearTimeout(this.timer);
      window.removeEventListener('online', again);
      this.timer = null;
      this.retry = null;
      // A try now would only open the closed re-login dialog again.
      if (loginPutOff()) return this.wait(tries + 1, error);
      void this.send(tries + 1);
    };
    this.retry = again;
    this.timer = setTimeout(again, retryDelay(tries));
    window.addEventListener('online', again);
    this.publish({ kind: 'retrying', error, unsure: unanswered.has(this.attemptId) });
  }

  private verdict(error: unknown, outcome: 'refused' | 'unanswered' | null): SubmissionState {
    if (this.closed && outcome) return { kind: 'closed', resultId: this.closed.resultId };
    const doubted = outcome === 'refused' && unanswered.has(this.attemptId);
    return { kind: 'failed', error, outcome: doubted ? 'unanswered' : outcome };
  }

  /** Tests: the module outlives a test's page. */
  static dropAll(): void {
    for (const submission of [...running.values()]) submission.drop();
    unanswered.clear();
    ends.clear();
    for (const page of leftPages.values()) page.retire();
    leftPages.clear();
  }
}
