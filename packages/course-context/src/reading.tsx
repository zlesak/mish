/**
 * A reader's own progress in a chapter, as the course page (remote `courses`) and the list of chapters (remote
 * `chapters`) say it (#663, #669): one rule, one set of words (catalog `common:reading`) and one icon per state.
 */
import type { ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';

export type ReadingState = 'not-started' | 'reading' | 'read';

/** Subchapters of the current content read, of how many there are. */
export interface ReadingCount {
  read: number;
  total: number;
}

/** What `GET /chapters/reading-progress` says of one started chapter, as far as a count needs it. */
export interface ReadingEntry {
  chapter: { id?: string };
  progress: { readSubchapterIds: readonly string[] };
  subchapterCount: number;
}

/** The counts by chapter id; a chapter without one is not started, or was not asked about. */
export function readingCounts(entries: readonly ReadingEntry[]): ReadonlyMap<string | undefined, ReadingCount> {
  return new Map(
    entries.map((e) => [e.chapter.id, { read: e.progress.readSubchapterIds.length, total: e.subchapterCount }]),
  );
}

/** No count: nothing started. A chapter whose subchapters are all gone has nothing to say either. */
export function readingState(count: ReadingCount | undefined): ReadingState {
  if (!count || count.total === 0) return 'not-started';
  return count.read >= count.total ? 'read' : 'reading';
}

/** "Nezačato" / "Rozečteno 3 z 8" / "Přečteno". */
export function useReadingText(): (count: ReadingCount | undefined) => string {
  const { t } = useTranslation('common');
  return (count) => {
    const state = readingState(count);
    if (state === 'read') return t('reading.read');
    if (state === 'not-started') return t('reading.notStarted');
    return t('reading.reading', { read: count!.read, total: count!.total });
  };
}

// A shape of its own for each state, so the state is not told by colour alone (WCAG 1.4.1).
const shapes: Record<ReadingState, ReactNode> = {
  'not-started': <circle cx="12" cy="12" r="9" />,
  reading: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" />
    </>
  ),
  read: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12 3 3 5-6" />
    </>
  ),
};

/** Decoration beside the words; its size comes from the caller's CSS. */
export function ReadingIcon({ state }: { state: ReadingState }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" focusable="false">
      {shapes[state]}
    </svg>
  );
}
