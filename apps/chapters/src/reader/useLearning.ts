import { useEffect } from 'react';
import { useFlag } from '@mish/flags/web';
import { useLearningCollector } from '@mish/learning';

/** AN-045: a record holds at most 30 minutes; a shorter stay than this is a click through, not reading. */
export const MAX_DWELL_MS = 30 * 60_000;
export const MIN_DWELL_MS = 1_000;

/**
 * Reading time of the subchapter on screen (T2 `subchapter-dwell`, ADR 0008 R71, AN-046): the reader shows one step at
 * a time, so the subchapter is on screen from the moment it becomes the current step until another one does or the
 * reader is left. Only visible time counts (the collector's timer pauses while the tab is hidden); when the page is
 * hidden the time so far is handed over before the batch goes, and counting goes on from 0 after it comes back. The
 * introduction (no subchapter id) is not recorded. Nothing at all with `analytics.client` off, with
 * `analytics.reading-time` off (AN-047) or for a teacher.
 */
export function useLearning(chapterId: string, subchapterId: string | null): void {
  const collector = useLearningCollector();
  const measured = useFlag('analytics.reading-time');
  useEffect(() => {
    if (!measured || collector === null || chapterId === '' || subchapterId === null) return;
    const timer = collector.timer();
    const emit = (): void => {
      const durationMs = Math.min(timer.take(), MAX_DWELL_MS);
      if (durationMs >= MIN_DWELL_MS) collector.push({ kind: 'subchapter-dwell', chapterId, subchapterId, durationMs });
    };
    const off = collector.beforeFlush(emit);
    return () => {
      off();
      emit();
      timer.stop();
    };
  }, [measured, collector, chapterId, subchapterId]);
}
