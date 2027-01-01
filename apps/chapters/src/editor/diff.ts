// PV-13 (#54): "Zobrazit rozdíly" in the conflict dialog. A plain line diff of the chapter's text, per subchapter
// (the introduction, then each level-1 heading's unit), without a library: the texts are short (one subchapter), so
// the longest common subsequence table is cheap; a pair too large for it is shown as all removed, then all added.
import { blockTexts, buildOutline, type ChapterContent, type ContentBlock, type WorkCredit } from '@mish/content';

/** The lines of a picture's origin (CH-069): their words are the caller's. */
export type CreditLines = (credit: WorkCredit) => readonly string[];

export interface DiffLine {
  readonly kind: 'same' | 'added' | 'removed';
  readonly text: string;
}

export interface SubchapterDiff {
  /** The level-1 heading's block id; null = the introduction. */
  readonly id: string | null;
  /** The heading's text (the saved version's, else mine); null = the introduction. */
  readonly title: string | null;
  readonly lines: readonly DiffLine[];
}

/** Above this many table cells the diff gives up on common lines (a few MB of memory at most). */
const MAX_CELLS = 1_000_000;

/** `a` → `b`: lines only in `a` are `removed`, only in `b` `added`, common ones `same` (LCS). */
export function lineDiff(a: readonly string[], b: readonly string[]): DiffLine[] {
  if (a.length * b.length > MAX_CELLS) {
    return [
      ...a.map((text) => ({ kind: 'removed' as const, text })),
      ...b.map((text) => ({ kind: 'added' as const, text })),
    ];
  }
  const width = b.length + 1;
  // lcs[i * width + j] = length of the LCS of a[i..] and b[j..]
  const lcs = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i * width + j] =
        a[i] === b[j]
          ? lcs[(i + 1) * width + j + 1]! + 1
          : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i]! });
      i++;
      j++;
    } else if (lcs[(i + 1) * width + j]! >= lcs[i * width + j + 1]!) {
      out.push({ kind: 'removed', text: a[i++]! });
    } else {
      out.push({ kind: 'added', text: b[j++]! });
    }
  }
  while (i < a.length) out.push({ kind: 'removed', text: a[i++]! });
  while (j < b.length) out.push({ kind: 'added', text: b[j++]! });
  return out;
}

interface Unit {
  readonly id: string | null;
  readonly title: string | null;
  readonly lines: string[];
}

/** The introduction and the subchapters of a document, each as its text lines (one per block text). */
function units(content: ChapterContent, creditLines: CreditLines): Unit[] {
  const outline = buildOutline(content);
  const byId = new Map(content.blocks.map((b) => [b.id, b]));
  const texts = (block: ContentBlock | undefined) => [
    ...blockTexts(block),
    ...(block?.type === 'image' && block.data.credit ? creditLines(block.data.credit) : []),
  ];
  const lines = (ids: readonly string[]) => ids.flatMap((id) => texts(byId.get(id)).map((t) => t.trim()));
  return [
    { id: null, title: null, lines: lines(outline.introBlockIds) },
    ...outline.subchapters.map((s) => ({ id: s.id, title: s.title, lines: lines(s.blockIds) })),
  ];
}

/**
 * `mine` (the editor's unsaved text) against `theirs` (the version saved meanwhile): the subchapters whose text
 * differs, matched by heading block id (stable across renames), in the saved version's order, then those only mine.
 */
export function diffBySubchapter(
  mine: ChapterContent,
  theirs: ChapterContent,
  creditLines: CreditLines = (credit) => Object.values(credit),
): SubchapterDiff[] {
  const own = units(mine, creditLines);
  const saved = units(theirs, creditLines);
  const ownById = new Map(own.map((u) => [u.id, u]));
  const savedIds = new Set(saved.map((u) => u.id));
  const pairs = [
    ...saved.map((s) => ({ s, m: ownById.get(s.id) })),
    ...own.filter((m) => !savedIds.has(m.id)).map((m) => ({ s: undefined, m })),
  ];
  const out: SubchapterDiff[] = [];
  for (const { s, m } of pairs) {
    const lines = lineDiff(m?.lines ?? [], s?.lines ?? []);
    if (lines.every((l) => l.kind === 'same')) continue;
    out.push({ id: (s ?? m)!.id, title: s?.title ?? m?.title ?? null, lines });
  }
  return out;
}
