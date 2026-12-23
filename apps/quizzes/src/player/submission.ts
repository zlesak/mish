// One submission of an attempt, from the press (or the end of the time) to its outcome. It lives outside the page: it goes
// on after the student leaves, and a page that comes back joins it instead of sending a second one. Its states go to the
// attached page: `show` while it is on screen, `left` (which says them in a message) once it is gone.
import { failureOutcome, isApiError } from '@mish/api-client';
import { createIdempotencyKey } from '@mish/api-client/idempotency';
import { submitQuizAttempt, type AttemptSubmit, type QuizResult } from '@mish/api-client/assessment';
import { getAuthClient } from '@mish/auth';
import { isTransient, retryDelay, type AnswerSaver } from './saves';

type Answers = AttemptSubmit['answers'];

export type SubmissionState =
  | { kind: 'sending' }
  /** The time is up and a try failed: it is sent again until the server answers. */
  | { kind: 'retrying'; error: unknown }
  | { kind: 'stored'; result: QuizResult; answers: Answers; auto: boolean }
  | { kind: 'closed'; resultId: string | undefined }
  /**
   * `outcome`: 'refused' = nothing is handed in; null = the session ended. `doubted`: this try was refused, but an
   * earlier one had no answer and the server may hold it, so the outcome is 'unanswered'.
   */
  | { kind: 'failed'; error: unknown; outcome: 'refused' | 'unanswered' | null; doubted?: boolean };

/** The page of the attempt. */
export interface SubmissionPage {
  show(state: SubmissionState): void;
  /** The same, once the page is gone. */
  left(state: SubmissionState): void;
  /** Takes back what `left` said. */
  withdraw(): void;
  /** The page's answers: what the server has not confirmed goes with the submission. */
  saver: AnswerSaver;
  /** The time is up, so a failed try is repeated. */
  timeUp(): boolean;
}

const running = new Map<string, Submission>();
/** Attempts with a try that got no answer: the server may hold it, whatever a later try is told. */
const unanswered = new Set<string>();

const signedIn = () => {
  const state = getAuthClient().getState();
  return 'user' in state ? state.user.id : undefined;
};

export class Submission {
  private state: SubmissionState = { kind: 'sending' };
  /** The last page attached, and whether it is still there. */
  private page: SubmissionPage | null = null;
  private here = false;
  private watching = false;
  private started = false;
  private saidRetrying = false;
  private closed: { resultId: string | undefined } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private retry: (() => void) | null = null;
  private readonly key = createIdempotencyKey();
  private readonly owner = signedIn();

  private constructor(
    private readonly attemptId: string,
    private readonly auto: boolean,
  ) {}

  static running(attemptId: string): Submission | undefined {
    return running.get(attemptId);
  }

  /** A new one, sent by `start`. A page joins a running one as it opens, so there is never a second beside it. */
  static create(attemptId: string, auto: boolean): Submission {
    const submission = new Submission(attemptId, auto);
    running.set(attemptId, submission);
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
    this.tell(state);
  }

  /** Says it to the student who left, never to somebody who signed in after them. */
  private tell(state: SubmissionState): void {
    const user = signedIn();
    if (user !== this.owner) {
      if (user) this.page?.withdraw();
      return;
    }
    this.page?.left(state);
    if (this.watching) return;
    this.watching = true;
    const stop = getAuthClient().subscribe(() => {
      const next = signedIn();
      if (!next || next === this.owner) return;
      stop();
      this.page?.withdraw();
    });
  }

  private end(state: SubmissionState): void {
    this.drop();
    if (state.kind === 'stored' || state.kind === 'closed') unanswered.delete(this.attemptId);
    this.publish(state);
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
    // Somebody else signed in (or nobody is): nothing is sent as them, and nothing is said to them.
    if (signedIn() !== this.owner)
      return this.end({ kind: 'failed', error: new Error('session changed'), outcome: null });
    const answers = this.page?.saver.unsaved() ?? [];
    try {
      // The same key for the same body: a changed one would be refused as IDEMPOTENCY_KEY_MISMATCH.
      const result = await submitQuizAttempt(
        this.attemptId,
        { answers },
        { headers: { 'Idempotency-Key': this.key.keyFor(answers) } },
      );
      this.end({ kind: 'stored', result, answers, auto: this.auto });
    } catch (error) {
      if (isApiError(error) && error.status === 409) {
        const resultId = error.params?.['resultId'];
        return this.end({ kind: 'closed', resultId: typeof resultId === 'string' ? resultId : undefined });
      }
      const outcome = signedIn() === this.owner ? failureOutcome(error) : null;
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
      void this.send(tries + 1);
    };
    this.retry = again;
    this.timer = setTimeout(again, retryDelay(tries));
    window.addEventListener('online', again);
    this.publish({ kind: 'retrying', error });
  }

  private verdict(error: unknown, outcome: 'refused' | 'unanswered' | null): SubmissionState {
    if (this.closed && outcome) return { kind: 'closed', resultId: this.closed.resultId };
    const doubted = outcome === 'refused' && unanswered.has(this.attemptId);
    return { kind: 'failed', error, outcome: doubted ? 'unanswered' : outcome, doubted };
  }

  /** Tests: the module outlives a test's page. */
  static dropAll(): void {
    for (const submission of [...running.values()]) submission.drop();
    unanswered.clear();
  }
}
