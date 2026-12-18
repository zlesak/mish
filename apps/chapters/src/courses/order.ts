/** A chapter in the course editor: what the list shows; the order of the array is the course's order (CRS-004). */
export interface EditorChapter {
  chapterId: string;
  name: string;
  state: 'draft' | 'published';
  /**
   * The chapter belongs to none of the course's owners: a course grant does not reach it, its own owner grants it
   * (Q13 no, CRS-026) – the editor says so (to a teacher: an admin's grant reaches every chapter, #389).
   */
  foreign: boolean;
}

/** The most chapters a course holds (CRS-031, `chapterIds` maxItems 100). */
export const MAX_COURSE_CHAPTERS = 100;

/** `items` with the item at `from` moved to `to` (both clamped); the same array when nothing moves. */
export function move<T>(items: readonly T[], from: number, to: number): readonly T[] {
  const target = Math.max(0, Math.min(items.length - 1, to));
  if (from < 0 || from >= items.length || from === target) return items;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(target, 0, moved as T);
  return next;
}
