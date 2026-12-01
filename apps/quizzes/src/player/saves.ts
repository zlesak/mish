// Saving answers while the student works (R48, ASM-014, ASM-054): every change goes to the server at once as
// `PUT /attempts/{id}/answers/{questionId}` with `clientSeq`; the server keeps only a higher `clientSeq` than it has, so
// requests that arrive out of order never overwrite a newer answer. The client numbers from the `savedSeq` the server
// gave it (start / read / save response): next = highest seen + 1, so after a reload it continues, not from 1.
// Failed writes are retried in memory with a backoff (nothing goes to localStorage, R48; offline queue is v1.1, #137).
// Pure of React and of the network: `send` and the timers are injected, so the ordering is tested with a fake server.
import { isApiError } from '@mish/api-client';
import type { AnswerSave, AnswerSaved, SavedAnswer, StudentAnswer } from '@mish/api-client/assessment';

export type SaveStatus = 'saved' | 'saving' | 'retrying' | 'draft' | 'failed';

interface Entry {
  answer: StudentAnswer;
  /** Highest `clientSeq` issued for this question (or seen from the server). */
  seq: number;
  /** Highest `savedSeq` the server confirmed. */
  confirmed: number;
  /** Changed locally and not sent yet (an open answer while the student types, ASM-014). */
  draft: boolean;
  inFlight: number;
  retry: (() => void) | null;
  failed: boolean;
  /** The server refused this answer (422, not the save cap): it is not sent with the submission either (DEVCR NIT-2). */
  refused: boolean;
}

export interface SaverEvents {
  /** A save response carried the server's time (re-anchor the countdown). */
  onTiming: (saved: AnswerSaved) => void;
  /** The attempt is closed (`409 ATTEMPT_CLOSED`): its result exists. */
  onClosed: (resultId: string | undefined) => void;
  /** The server has a newer answer than this page ever sent (another tab): reload the attempt. */
  onStale: () => void;
  /** A save the server refused (`422`, `404`): not retried. `writeLimit` = the R52 cap of saves per attempt. */
  onRefused: (error: unknown, writeLimit: boolean, questionId: string) => void;
  /** Anything changed (status, connection): re-render. */
  onChange: () => void;
}

export interface SaverOptions extends Partial<SaverEvents> {
  send: (questionId: string, body: AnswerSave) => Promise<AnswerSaved>;
  /** Runs `fn` after `ms`; returns a cancel function (setTimeout in the app, controlled in tests). */
  schedule: (fn: () => void, ms: number) => () => void;
}

const noEvents: SaverEvents = {
  onTiming: () => undefined,
  onClosed: () => undefined,
  onStale: () => undefined,
  onRefused: () => undefined,
  onChange: () => undefined,
};

/** Backoff of retries: 1, 2, 4, 8, 16, then 30 s. */
export const retryDelay = (attempt: number) => Math.min(30_000, 1000 * 2 ** attempt);

/** A failure worth retrying: no connection, the gateway or the service briefly down, rate limited, session renewing. */
export function isTransient(error: unknown): boolean {
  if (!isApiError(error)) return true; // fetch threw: no connection
  return error.status >= 500 || error.status === 429 || error.status === 408 || error.status === 401;
}

const isWriteLimit = (error: unknown) =>
  isApiError(error) && (error.errors ?? []).some((e) => e.code === 'ATTEMPT_WRITE_LIMIT');

export class AnswerSaver {
  private entries = new Map<string, Entry>();
  private stopped = false;
  /** The R52 cap of saves was hit: changes are still kept and go with the submission, nothing more is sent. */
  private paused = false;
  private readonly options: SaverOptions & SaverEvents;

  constructor(saved: readonly SavedAnswer[], options: SaverOptions) {
    this.options = { ...noEvents, ...options };
    this.reset(saved);
  }

  /** The page's handlers (set after render, so they always see its latest state). */
  setEvents(events: SaverEvents): void {
    Object.assign(this.options, events);
  }

  /** Starts over from the server's saved answers (after a reload of the attempt). */
  reset(saved: readonly SavedAnswer[]): void {
    for (const entry of this.entries.values()) entry.retry?.();
    this.entries.clear();
    for (const s of saved) {
      this.entries.set(s.questionId, {
        answer: s.answer,
        seq: s.savedSeq,
        confirmed: s.savedSeq,
        draft: false,
        inFlight: 0,
        retry: null,
        failed: false,
        refused: false,
      });
    }
  }

  answer(questionId: string): StudentAnswer | undefined {
    return this.entries.get(questionId)?.answer;
  }

  /** Answered = the student changed the input at least once (ASM-023), saved or not yet. */
  isAnswered(questionId: string): boolean {
    return this.entries.has(questionId);
  }

  /**
   * The server refused the current answer (422, not the save cap): it will not go with the submission, so the page
   * counts the question as not answered until the student changes it (DEVCR-M3-9 R2-2).
   */
  isRefused(questionId: string): boolean {
    return this.entries.get(questionId)?.refused === true;
  }

  status(questionId: string): SaveStatus | null {
    const e = this.entries.get(questionId);
    if (!e) return null;
    if (e.failed) return 'failed';
    if (e.draft) return 'draft';
    if (e.retry) return 'retrying';
    if (e.confirmed >= e.seq) return 'saved';
    return 'saving';
  }

  /** A save failed for lack of connection and waits for its retry (the page shows a banner). */
  get offline(): boolean {
    return [...this.entries.values()].some((e) => e.retry !== null);
  }

  /** Something is not on the server yet (leaving the page would lose it). */
  get pending(): boolean {
    return [...this.entries.values()].some((e) => e.draft || e.confirmed < e.seq);
  }

  /** A change: kept and sent now. */
  set(questionId: string, answer: StudentAnswer): void {
    this.draft(questionId, answer);
    this.flush(questionId);
  }

  /** A change kept locally only, until `flush` (the open answer is sent after a pause in typing, ASM-014). */
  draft(questionId: string, answer: StudentAnswer): void {
    if (this.stopped) return;
    const e = this.entries.get(questionId);
    if (e) {
      e.answer = answer;
      e.draft = true;
      e.refused = false; // a new answer: the refusal was about the old one
    } else {
      this.entries.set(questionId, {
        answer,
        seq: 0,
        confirmed: 0,
        draft: true,
        inFlight: 0,
        retry: null,
        failed: false,
        refused: false,
      });
    }
    this.options.onChange();
  }

  /** Sends the question's draft, if there is one. */
  flush(questionId: string): void {
    const e = this.entries.get(questionId);
    if (!e || !e.draft || this.stopped || this.paused) return;
    e.draft = false;
    e.failed = false;
    e.refused = false;
    e.seq += 1;
    this.sendEntry(questionId, e, e.seq, e.answer, 0);
  }

  /**
   * What the submission must carry (ASM-014, ASM-041): answers not confirmed by the server yet – drafts, saves in
   * flight or waiting for a retry, those stopped by the save cap. Not an answer the server refused (422): the server
   * would refuse the whole submission. Questions never touched are not sent (they are `unanswered`).
   */
  unsaved(): { questionId: string; answer: StudentAnswer }[] {
    return [...this.entries.entries()]
      .filter(([, e]) => !e.refused && (e.draft || e.failed || e.confirmed < e.seq))
      .map(([questionId, e]) => ({ questionId, answer: e.answer }));
  }

  /** After the submission or the closing: no more writes, retries cancelled, late responses ignored. */
  stop(): void {
    this.stopped = true;
    for (const e of this.entries.values()) {
      e.retry?.();
      e.retry = null;
    }
  }

  private sendEntry(questionId: string, e: Entry, seq: number, answer: StudentAnswer, attempt: number): void {
    e.inFlight += 1;
    this.options.onChange();
    this.options.send(questionId, { clientSeq: seq, answer }).then(
      (saved) => {
        e.inFlight -= 1;
        if (this.stopped || this.entries.get(questionId) !== e) return;
        e.confirmed = Math.max(e.confirmed, saved.savedSeq);
        this.options.onTiming(saved);
        if (saved.savedSeq > e.seq) {
          // The server holds an answer this page never sent: another tab wrote it (ASM-054).
          e.seq = saved.savedSeq;
          this.options.onStale();
        }
        this.options.onChange();
      },
      (error: unknown) => {
        e.inFlight -= 1;
        if (this.stopped || this.entries.get(questionId) !== e) return;
        if (isApiError(error) && error.status === 409 && error.code === 'ATTEMPT_CLOSED') {
          const resultId = error.params?.['resultId'];
          this.stop();
          this.options.onClosed(typeof resultId === 'string' ? resultId : undefined);
          return;
        }
        if (seq < e.seq || e.confirmed >= seq) {
          // A newer change of this question is on its way (or already saved): this one does not matter any more.
          this.options.onChange();
          return;
        }
        if (isTransient(error)) {
          const cancel = this.options.schedule(() => {
            e.retry = null;
            if (this.stopped || seq < e.seq || e.confirmed >= seq) return this.options.onChange();
            this.sendEntry(questionId, e, seq, answer, attempt + 1);
          }, retryDelay(attempt));
          e.retry = () => {
            cancel();
            e.retry = null;
          };
          this.options.onChange();
          return;
        }
        e.failed = true;
        const writeLimit = isWriteLimit(error);
        // The cap only stops saving: those answers still go with the submission. Any other refusal would make the
        // server refuse the whole submission (it checks every answer), so that answer stays out until changed again.
        if (writeLimit) this.paused = true;
        else e.refused = true;
        this.options.onRefused(error, writeLimit, questionId);
        this.options.onChange();
      },
    );
  }
}
