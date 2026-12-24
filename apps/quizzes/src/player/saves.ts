// Saving answers while the student works (R48, ASM-014, ASM-054): every change goes to the server at once as
// `PUT /attempts/{id}/answers/{questionId}` with `clientSeq`; the server keeps only a higher `clientSeq` than it has, so
// requests that arrive out of order never overwrite a newer answer. The client numbers from the `savedSeq` the server
// gave it (start / read / save response): next = highest seen + 1, so after a reload it continues, not from 1.
// Failed writes are retried with a backoff; the answers not confirmed yet are also handed to `persist` (the IndexedDB
// queue of R65, localQueue.ts) and come back with `restore` after a reload. Back online, `retryNow` sends at once.
// Pure of React and of the network: `send` and the timers are injected, so the ordering is tested with a fake server.
import { isApiError, sameContent } from '@mish/api-client';
import { isEmptyAnswer } from '@mish/quiz-core';
import type { AnswerSave, AnswerSaved, SavedAnswer, StudentAnswer } from '@mish/api-client/assessment';
import type { QueuedAnswers } from './localQueue';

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
  /** Cancels the scheduled retry. */
  retry: (() => void) | null;
  /** Sends the scheduled retry now (back online). */
  retryNow: (() => void) | null;
  failed: boolean;
  /** The server refused this answer (422, not the save cap): it is not sent with the submission either (DEVCR NIT-2). */
  refused: boolean;
  /** The server holds an answer of another window over the one sent from here. */
  lost?: boolean;
}

export interface SaverEvents {
  /** A save response carried the server's time (re-anchor the countdown). */
  onTiming: (saved: AnswerSaved) => void;
  /** The attempt is closed (`409 ATTEMPT_CLOSED`): its result exists. */
  onClosed: (resultId: string | undefined) => void;
  /** The server has an answer of another tab over this page's: reload the attempt. */
  onStale: () => void;
  /** An answer of another tab took the place of this page's, from a save's response. */
  onReplaced: () => void;
  /** False once the attempt is being handed in: what is on the screen is then not replaced by a save's response. */
  canReplace: () => boolean;
  /** A save the server refused (`422`, `404`): not retried. `writeLimit` = the R52 cap of saves per attempt. */
  onRefused: (error: unknown, writeLimit: boolean, questionId: string) => void;
  /** Anything changed (status, connection): re-render. */
  onChange: () => void;
}

export interface SaverOptions extends Partial<SaverEvents> {
  send: (questionId: string, body: AnswerSave) => Promise<AnswerSaved>;
  /** Runs `fn` after `ms`; returns a cancel function (setTimeout in the app, controlled in tests). */
  schedule: (fn: () => void, ms: number) => () => void;
  /** R65: the answers the server has not confirmed, with the clientSeq each carries, after every change. */
  persist?: (pending: QueuedAnswers) => void;
}

const noEvents: SaverEvents = {
  onTiming: () => undefined,
  onClosed: () => undefined,
  onStale: () => undefined,
  onReplaced: () => undefined,
  canReplace: () => true,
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

/** The server's answer is over this page's: a higher number, or the same one sent with another answer. */
const isNewer = (server: SavedAnswer, e: Entry): boolean =>
  server.savedSeq > e.seq || (!e.draft && server.savedSeq === e.seq && !sameContent(server.answer, e.answer));

export class AnswerSaver {
  private entries = new Map<string, Entry>();
  private stopped = false;
  /** The R52 cap of saves was hit: changes are still kept and go with the submission, nothing more is sent. */
  private paused = false;
  private readonly options: SaverOptions & SaverEvents;

  constructor(saved: readonly SavedAnswer[], options: SaverOptions) {
    this.options = { ...noEvents, ...options };
    this.addSaved(saved);
  }

  /** The page's handlers (set after render, so they always see its latest state). */
  setEvents(events: SaverEvents): void {
    Object.assign(this.options, events);
  }

  /**
   * Starts over from the server's saved answers (after a reload of the attempt). A change the server has nothing newer
   * for stays: on its way, waiting for a retry, not sent yet, or stored after those answers were read. True if a change
   * gave way to another answer.
   */
  reset(saved: readonly SavedAnswer[]): boolean {
    let dropped = false;
    const own: [string, Entry][] = [];
    for (const [questionId, e] of this.entries) {
      const server = saved.find((s) => s.questionId === questionId);
      const unsent = e.draft || e.confirmed < e.seq;
      if (!e.lost && !(server && isNewer(server, e)) && (unsent || e.seq > (server?.savedSeq ?? 0))) {
        own.push([questionId, e]);
        continue;
      }
      e.retry?.();
      // What was stored, and what the server refused (422), is not replaced by another window.
      if (!e.lost && (!unsent || e.refused)) continue;
      if (server ? !sameContent(server.answer, e.answer) : !isEmptyAnswer(e.answer)) dropped = true;
    }
    this.entries.clear();
    this.addSaved(saved);
    for (const [questionId, e] of own) this.entries.set(questionId, e);
    this.persistNow();
    return dropped;
  }

  /**
   * Takes over what another window has stored meanwhile (#716): a higher number than this page's, or the same one with
   * another answer (both wrote it, the server kept the first). A change not sent yet gives way only to a higher number.
   * False if every question shows what it did; 'replaced' if a change the server did not have gave way.
   */
  adopt(saved: readonly SavedAnswer[]): false | 'shown' | 'replaced' {
    if (this.stopped) return false;
    const newer = saved.filter((s) => {
      const e = this.entries.get(s.questionId);
      if (!e) return !isEmptyAnswer(s.answer);
      return isNewer(s, e);
    });
    if (newer.length === 0) return false;
    const replaced = newer.some((s) => {
      const e = this.entries.get(s.questionId);
      return e !== undefined && (e.lost || e.draft || e.confirmed < e.seq);
    });
    for (const s of newer) this.entries.get(s.questionId)?.retry?.();
    this.addSaved(newer);
    this.changed();
    return replaced ? 'replaced' : 'shown';
  }

  private addSaved(saved: readonly SavedAnswer[]): void {
    for (const s of saved) {
      this.entries.set(s.questionId, {
        answer: s.answer,
        seq: s.savedSeq,
        confirmed: s.savedSeq,
        draft: false,
        inFlight: 0,
        retry: null,
        retryNow: null,
        failed: false,
        refused: false,
      });
    }
  }

  /**
   * ASM-062: answers from the local queue that the server does not have (`seq` > `savedSeq`) are sent again with the
   * same clientSeq – idempotent if an earlier request did arrive; older or equal ones are dropped (the server's wins).
   */
  restore(queued: QueuedAnswers): void {
    if (this.stopped) return;
    const replay: string[] = [];
    for (const [questionId, q] of Object.entries(queued)) {
      const e = this.entries.get(questionId);
      const known = e ? Math.max(e.seq, e.confirmed) : 0;
      if (!Number.isInteger(q.seq) || q.seq <= known) continue;
      if (e) {
        e.answer = q.answer;
        e.seq = q.seq - 1;
        e.draft = true;
        e.refused = false;
      } else {
        this.entries.set(questionId, {
          answer: q.answer,
          seq: q.seq - 1,
          confirmed: 0,
          draft: true,
          inFlight: 0,
          retry: null,
          retryNow: null,
          failed: false,
          refused: false,
        });
      }
      replay.push(questionId);
    }
    for (const questionId of replay) this.flush(questionId);
    this.changed();
  }

  /** Back online (`online` event): every save waiting for its backoff goes now (ASM-062). */
  retryNow(): void {
    if (this.stopped) return;
    for (const e of [...this.entries.values()]) e.retryNow?.();
  }

  /** Answers not on the server yet (the offline banner's count). */
  get pendingCount(): number {
    return this.unsaved().length;
  }

  /** Answers not confirmed by the server, each with the clientSeq it carries. */
  pendingQueue(): QueuedAnswers {
    const out: QueuedAnswers = {};
    for (const [questionId, e] of this.entries) {
      if (e.refused || !(e.draft || e.failed || e.confirmed < e.seq)) continue;
      // A draft goes out as the next number; a sent one keeps its own (a replay must not outrun a newer change).
      out[questionId] = { answer: e.answer, seq: e.draft ? e.seq + 1 : e.seq };
    }
    return out;
  }

  private persistNow(): void {
    if (!this.stopped) this.options.persist?.(this.pendingQueue());
  }

  /** Every state change: the local queue and the page. */
  private changed(): void {
    this.persistNow();
    this.options.onChange();
  }

  answer(questionId: string): StudentAnswer | undefined {
    return this.entries.get(questionId)?.answer;
  }

  /**
   * Answered = the current answer, saved or not yet, is not empty (ASM-023 as rewritten by #250; `isEmptyAnswer` of
   * @mish/quiz-core is the one definition the server grades with). A cleared answer is still saved – with the next
   * clientSeq, so an older replay never brings the old one back – but it counts as not answered.
   */
  isAnswered(questionId: string): boolean {
    const e = this.entries.get(questionId);
    return e !== undefined && !isEmptyAnswer(e.answer);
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
    if (e.lost) return null; // not what the server has: it is about to be read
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
      e.lost = false; // a new answer: another window's was over the old one
      e.refused = false; // a new answer: the refusal was about the old one
    } else {
      this.entries.set(questionId, {
        answer,
        seq: 0,
        confirmed: 0,
        draft: true,
        inFlight: 0,
        retry: null,
        retryNow: null,
        failed: false,
        refused: false,
      });
    }
    this.changed();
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
      e.retryNow = null;
    }
  }

  /** The other tab's stored answer in place of this page's. */
  private take(e: Entry, seq: number, answer: StudentAnswer): void {
    const differs = !sameContent(answer, e.answer);
    e.retry?.();
    Object.assign(e, { answer, confirmed: seq, lost: false, failed: false, refused: false });
    if (differs) this.options.onReplaced();
  }

  private sendEntry(questionId: string, e: Entry, seq: number, answer: StudentAnswer, attempt: number): void {
    e.inFlight += 1;
    this.changed();
    this.options.send(questionId, { clientSeq: seq, answer }).then(
      (saved) => {
        e.inFlight -= 1;
        if (this.stopped || this.entries.get(questionId) !== e) return;
        // An older request says nothing about the newer change sent under the number the server now holds.
        e.confirmed = Math.max(e.confirmed, saved.savedSeq === e.seq && seq < e.seq ? seq : saved.savedSeq);
        this.options.onTiming(saved);
        // The server holds an answer this page never sent, under a higher number or under the one of this page's latest
        // change, which was therefore not stored: another tab wrote it (ASM-054).
        if (saved.savedSeq > e.seq || (saved.stored === false && seq === e.seq)) {
          e.seq = saved.savedSeq;
          // An answer still being typed is newer than that one: it goes with the next number.
          if (!e.draft) {
            if (saved.storedAnswer && this.options.canReplace()) this.take(e, saved.savedSeq, saved.storedAnswer);
            else e.lost = true;
          }
          this.options.onStale();
        }
        this.changed();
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
          this.changed();
          return;
        }
        if (isTransient(error)) {
          const fire = () => {
            e.retry = null;
            e.retryNow = null;
            if (this.stopped || seq < e.seq || e.confirmed >= seq) return this.changed();
            this.sendEntry(questionId, e, seq, answer, attempt + 1);
          };
          const cancel = this.options.schedule(fire, retryDelay(attempt));
          e.retry = () => {
            cancel();
            e.retry = null;
            e.retryNow = null;
          };
          e.retryNow = () => {
            cancel();
            fire();
          };
          this.changed();
          return;
        }
        e.failed = true;
        const writeLimit = isWriteLimit(error);
        // The cap only stops saving: those answers still go with the submission. Any other refusal would make the
        // server refuse the whole submission (it checks every answer), so that answer stays out until changed again.
        if (writeLimit) this.paused = true;
        else e.refused = true;
        this.options.onRefused(error, writeLimit, questionId);
        this.changed();
      },
    );
  }
}
