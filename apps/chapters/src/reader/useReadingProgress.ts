// Reading progress in the reader (#88, ADR 0007 R56, CH-030…031): what the reader has read, and the writes that keep the
// server's copy current. A subchapter counts as read when its end marker scrolls into view (IntersectionObserver on a
// marker after the step's last block), never when it is opened or clicked; opening only becomes "the last subchapter".
// Writes are best effort (a failed write is dropped, the text is what matters) and throttled to one per 10 s per
// chapter; leaving the page sends what is still waiting, so a quick reader loses nothing.
import { useEffect, useMemo, useState, type RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isApiError } from '@mish/api-client';
import {
  getGetChapterReadingProgressQueryKey,
  updateChapterReadingProgress,
  useGetChapterReadingProgress,
} from '@mish/api-client/chapters';
import type { ReadingStep } from './steps';

/** Attribute on the marker after a step's last block; its value is the step index. */
export const STEP_END_ATTR = 'data-step-end';
/** R56: at most one write per chapter in this window. */
export const WRITE_INTERVAL_MS = 10_000;
/** A `read: true` write that fails is tried again, once per window, this many times in all. */
const MAX_ATTEMPTS = 3;

export interface ProgressWrite {
  subchapterId: string;
  read: boolean;
}

/**
 * The write queue of one chapter. A step that is touched again moves to the end of the queue and keeps `read` once
 * it was set, so the last entry is always the subchapter the reader is on (the server stores it as the last one).
 * One entry goes out per window; `flush` sends the rest at once (leaving the page).
 */
export class ProgressWriter {
  private queue: (ProgressWrite & { attempts: number })[] = [];
  private lastSent = Number.NEGATIVE_INFINITY;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly send: (write: ProgressWrite) => Promise<unknown>,
    private readonly now: () => number = Date.now,
    private readonly interval: number = WRITE_INTERVAL_MS,
  ) {}

  push(write: ProgressWrite): void {
    const earlier = this.queue.find((w) => w.subchapterId === write.subchapterId);
    this.queue = this.queue.filter((w) => w.subchapterId !== write.subchapterId);
    this.queue.push({ subchapterId: write.subchapterId, read: write.read || earlier?.read === true, attempts: 0 });
    this.pump();
  }

  /**
   * Sends everything that is waiting, now (the reader leaves), one after the other and the last-touched subchapter last,
   * so the server's "last subchapter" is the one the reader ended on even if answers are slow. Earlier entries that
   * only said "opened" (read: false) are dropped: the last write replaces them. No retry on this path.
   */
  flush(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const entries = this.queue.splice(0);
    const rest = entries.filter((w, i) => w.read || i === entries.length - 1);
    const next = (): void => {
      const write = rest.shift();
      if (write !== undefined) void this.dispatch(write).then(next);
    };
    next();
  }

  private pump(): void {
    if (this.timer !== null || this.queue.length === 0) return;
    const wait = Math.max(0, this.lastSent + this.interval - this.now());
    if (wait > 0) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.pump();
      }, wait);
      return;
    }
    const write = this.queue.shift()!;
    void this.dispatch(write, true).then(() => this.pump());
    this.pump();
  }

  /** Resolves when the write is over. A failed `read: true` goes back to the front of the queue (up to 3 tries, one per window). */
  private async dispatch(write: ProgressWrite & { attempts: number }, retry = false): Promise<void> {
    this.lastSent = this.now();
    try {
      await this.send({ subchapterId: write.subchapterId, read: write.read });
    } catch {
      // Best effort: a failed "opened" is not worth a message; a failed "read" is tried again until confirmed.
      if (
        retry &&
        write.read &&
        write.attempts < MAX_ATTEMPTS &&
        !this.queue.some((w) => w.subchapterId === write.subchapterId)
      ) {
        this.queue.unshift({ ...write, attempts: write.attempts + 1 });
      }
    }
  }
}

const isNotFound = (error: unknown) => isApiError(error) && error.status === 404;

export interface ReadingProgress {
  /** Ids of the subchapters read (server's and this visit's), only ones the chapter still has. */
  read: ReadonlySet<string>;
  /** Number of subchapters read / of subchapters (the introduction is not one). */
  readCount: number;
  total: number;
}

/** Marks the current step read when its end marker is seen, and queues the writes (see the file comment). */
export function useReadingProgress({
  chapterId,
  steps,
  current,
  articleRef,
  onGone,
}: {
  chapterId: string;
  steps: readonly ReadingStep[];
  current: number;
  articleRef: RefObject<HTMLElement | null>;
  /** PV-13: the progress answered 404 (the chapter deleted, or the access ended): the reader checks the chapter. */
  onGone?: () => void;
}): ReadingProgress {
  const queryClient = useQueryClient();
  const key = getGetChapterReadingProgressQueryKey(chapterId);
  const stored = useGetChapterReadingProgress(chapterId, { query: { retry: false } });
  const [marked, setMarked] = useState<ReadonlySet<string>>(() => new Set());
  const [writer] = useState(
    () =>
      new ProgressWriter((write) =>
        // keepalive: a write sent while the page is being left (closed tab, reload) still reaches the server.
        updateChapterReadingProgress(chapterId, write, { keepalive: true }).then(
          (progress) => queryClient.setQueryData(key, progress),
          (error: unknown) => {
            // `onGone` is stable (the reader's useCallback): the writer is made once per chapter.
            if (isNotFound(error)) onGone?.();
            throw error;
          },
        ),
      ),
  );
  const storedGone = stored.isError && isNotFound(stored.error);
  useEffect(() => {
    if (storedGone) onGone?.();
  }, [storedGone, onGone]);

  const read = useMemo(() => {
    const ids = new Set(stored.data?.readSubchapterIds ?? []);
    for (const id of marked) ids.add(id);
    return ids;
  }, [stored.data, marked]);

  const stepId = steps[current]?.id ?? null;

  // Opening a subchapter: it becomes the last one (read: false, CH-030). The introduction is not a subchapter.
  useEffect(() => {
    if (stepId !== null) writer.push({ subchapterId: stepId, read: false });
  }, [stepId, writer]);

  // The end of the subchapter reached: read. No observer where the browser has none (then nothing is marked read).
  const alreadyRead = stepId !== null && read.has(stepId);
  useEffect(() => {
    const root = articleRef.current;
    if (stepId === null || alreadyRead || root === null || typeof IntersectionObserver === 'undefined') return;
    const end = root.querySelector(`[${STEP_END_ATTR}="${current}"]`);
    if (end === null) return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      setMarked((before) => new Set(before).add(stepId));
      writer.push({ subchapterId: stepId, read: true });
    });
    observer.observe(end);
    return () => observer.disconnect();
  }, [articleRef, current, stepId, alreadyRead, writer]);

  // Leaving (another page, a closed or hidden tab): send what is still waiting.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') writer.flush();
    };
    const onPageHide = () => writer.flush();
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
      writer.flush();
    };
  }, [writer]);

  const subchapters = steps.filter((s) => s.id !== null);
  return { read, readCount: subchapters.filter((s) => read.has(s.id!)).length, total: subchapters.length };
}
