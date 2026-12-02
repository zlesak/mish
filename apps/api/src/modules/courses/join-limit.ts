import { randomUUID } from 'node:crypto';
import type { Collection, Db } from 'mongodb';
import { JOIN_ATTEMPT_LIMIT, JOIN_ATTEMPTS_COLLECTION, JOIN_WINDOW_MS } from './group';

/** The courses module's clock (AR-05: time at the edge; tests move it). */
export const COURSES_CLOCK = Symbol('mish.courses.clock');
export type Clock = () => Date;

interface Attempt {
  /** Random token of one in-flight or failed attempt. */
  id: string;
  at: Date;
}

/**
 * The TTL index is applied by MongoDB with the *database server's* clock, the window by the app's. Keeping the record
 * an hour longer than the window means a database clock up to an hour ahead of the app's cannot drop attempts the
 * window still counts (which would reset the limit, CRS-018); it only keeps a stale record longer (FIX-crs018).
 */
export const TTL_MARGIN_MS = 60 * 60_000;

export interface JoinAttemptsDocument {
  /** `sub` of the user. */
  _id: string;
  attempts: Attempt[];
  /**
   * TTL index: the document goes JOIN_WINDOW_MS + TTL_MARGIN_MS after the last attempt (every attempt in it is out of
   * the window long before).
   */
  expiresAt: Date;
}

export type Reservation =
  { readonly ok: true; readonly token: string } | { readonly ok: false; readonly retryAfterSeconds: number };

/**
 * CRS-018 (R62, S5): at most JOIN_ATTEMPT_LIMIT failed join-code attempts per user in the last JOIN_WINDOW_MS; then
 * every further attempt is 429 TOO_MANY_ATTEMPTS, with the correct code too, until the oldest of them leaves the window.
 *
 * Race-free under parallel requests: before the code is even looked at, one atomic update of the user's document drops
 * attempts older than the window and appends this one **only if** fewer than the limit remain. An attempt that turns
 * out to be a success (or a full group, which does not count) is taken back with `release`. A burst of parallel
 * guesses therefore gets at most JOIN_ATTEMPT_LIMIT evaluations, never one per request. An attempt counts while
 * `at > now - window`; Retry-After is the time until the oldest counted one leaves the window (at least 1 s).
 */
export class JoinLimiter {
  constructor(
    private readonly db: () => Db,
    private readonly clock: Clock,
  ) {}

  private get collection(): Collection<JoinAttemptsDocument> {
    return this.db().collection<JoinAttemptsDocument>(JOIN_ATTEMPTS_COLLECTION);
  }

  async reserve(sub: string): Promise<Reservation> {
    const now = this.clock();
    const cutoff = new Date(now.getTime() - JOIN_WINDOW_MS);
    const token = randomUUID();
    const doc = await this.collection.findOneAndUpdate(
      { _id: sub },
      [
        {
          $set: {
            attempts: { $filter: { input: { $ifNull: ['$attempts', []] }, cond: { $gt: ['$$this.at', cutoff] } } },
          },
        },
        {
          $set: {
            attempts: {
              $cond: [
                { $lt: [{ $size: '$attempts' }, JOIN_ATTEMPT_LIMIT] },
                { $concatArrays: ['$attempts', [{ id: token, at: now }]] },
                '$attempts',
              ],
            },
            expiresAt: new Date(now.getTime() + JOIN_WINDOW_MS + TTL_MARGIN_MS),
          },
        },
      ],
      { upsert: true, returnDocument: 'after' },
    );
    const attempts = doc?.attempts ?? [];
    if (attempts.some((a) => a.id === token)) return { ok: true, token };
    const oldest = Math.min(...attempts.map((a) => a.at.getTime()));
    const waitMs = oldest + JOIN_WINDOW_MS - now.getTime();
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) };
  }

  /** The attempt did not fail (joined, already a member, or a full group): it does not count. */
  async release(sub: string, token: string): Promise<void> {
    await this.collection.updateOne({ _id: sub }, { $pull: { attempts: { id: token } } });
  }
}
