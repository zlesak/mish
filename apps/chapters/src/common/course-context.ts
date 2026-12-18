/**
 * The course a chapter is being read in (NAV-009), remembered for this tab. The course page and "Další kapitola" link
 * with `?course=<courseId>`, but the reader's own moves (resuming at the last subchapter, the step links) rewrite the
 * query; the memory keeps the context until the reader asks for it. Only ids, in sessionStorage (gone with the tab);
 * the server still decides what the course shows (CRS-006), so a stale entry is harmless.
 */
const KEY = 'mish.course-context';

/**
 * Query key prefix of the course page's reading progress (CoursePage). #389: the reader invalidates it once a progress
 * write is answered, so "Zpět na kurz" shows what was just read (CH-030).
 */
export const COURSE_PROGRESS_KEY = 'course-progress';
const MAX_ENTRIES = 50;

function read(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** The course this chapter was last opened from in this tab, if any. */
export function rememberedCourse(chapterId: string): string | null {
  const value = read()[chapterId];
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Remembers that `chapterId` is read in `courseId` (the newest entries win; at most {@link MAX_ENTRIES}). */
export function rememberCourse(chapterId: string, courseId: string): void {
  try {
    const entries = Object.entries(read()).filter(([id]) => id !== chapterId);
    entries.push([chapterId, courseId]);
    sessionStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries.slice(-MAX_ENTRIES))));
  } catch (error) {
    // Storage full or blocked: the course context then lasts only as long as the URL carries it.
    console.warn('[courses] the course context could not be remembered', error);
  }
}

/** Forgets the course of `chapterId` (it is gone, or no longer holds the chapter). */
export function forgetCourse(chapterId: string): void {
  try {
    const entries = read();
    if (!(chapterId in entries)) return;
    delete entries[chapterId];
    sessionStorage.setItem(KEY, JSON.stringify(entries));
  } catch (error) {
    console.warn('[courses] the course context could not be forgotten', error);
  }
}
