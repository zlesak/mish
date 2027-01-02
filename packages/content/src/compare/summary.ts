// The numbers of a summary. It compares the words of the changed blocks up to a budget of work; the blocks beyond it are
// counted by how often each word occurs on the two sides, which misses a change of order.
import { blockTexts } from '@mish/content';
import { MAX_CELLS } from './align.js';
import { blockDetail, items, rows } from './detail.js';
import type { BlockEntry, ChapterDiff, DiffSummary } from './types.js';
import { canonical, dataOf, str } from './value.js';

/** In table cells: a few tenths of a second; a chapter of ordinary text stays well below it. */
const BUDGET = 200_000_000;
const ROUGH_TOKEN = /[\p{L}\p{N}_\p{M}]+|[^\s\p{L}\p{N}_\p{M}]/gu;
const ROUGH_WORD = /(?:[\p{L}\p{N}_]\p{M}*)+/gu;

const tokenCount = (text: string): number => text.match(ROUGH_TOKEN)?.length ?? 0;
const size = (block: unknown): number => (block === undefined ? 0 : tokenCount(canonical(block)));

/**
 * The sizes of the texts that are compared one with one, the longest first: the cells and caption of a table, the items
 * of a list, otherwise the block as a whole.
 */
function parts(block: unknown, whole: number): number[] {
  const data = dataOf(block);
  const cells = rows(data).flat();
  const texts = cells.length > 0 ? [...cells, str(data['caption'])] : items(data['items']).map((item) => item.content);
  return texts.length > 0 ? texts.map(tokenCount).sort((a, b) => b - a) : [whole];
}

/**
 * What comparing the words of a block costs, about: the longest texts of one side taken with the longest of the other,
 * the most any pairing can cost. Beyond MAX_CELLS the search for a few edits costs more.
 */
function cost({ older, newer }: BlockEntry): number {
  const a = size(older);
  const b = size(newer);
  const over = parts(newer, b);
  return parts(older, a).reduce(
    (sum, length, i) => {
      const cells = length * (over[i] ?? 0);
      return sum + (cells > MAX_CELLS ? 4 * MAX_CELLS : cells);
    },
    20 * (a + b),
  );
}

function bag(block: unknown): Map<string, number> {
  const counts = new Map<string, number>();
  for (const text of blockTexts(block)) {
    for (const [word] of text.matchAll(ROUGH_WORD)) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return counts;
}

const surplus = (from: ReadonlyMap<string, number>, over: ReadonlyMap<string, number>): number =>
  [...from].reduce((n, [word, count]) => n + Math.max(0, count - (over.get(word) ?? 0)), 0);

function countWords(blocks: readonly BlockEntry[], budget: number) {
  let wordsAdded = 0;
  let wordsRemoved = 0;
  let spent = 0;
  let wordsApproximate = false;
  // The cheapest first: as many blocks as possible are exact, the same ones whichever side is older.
  const byCost = blocks.map((block) => ({ block, cost: cost(block) })).sort((a, b) => a.cost - b.cost);
  for (const { block, cost: own } of byCost) {
    spent += own;
    if (spent <= budget) {
      const detail = blockDetail(block);
      wordsAdded += detail.wordsAdded;
      wordsRemoved += detail.wordsRemoved;
    } else {
      const older = bag(block.older);
      const newer = bag(block.newer);
      wordsAdded += surplus(newer, older);
      wordsRemoved += surplus(older, newer);
      wordsApproximate = true;
    }
  }
  return { wordsAdded, wordsRemoved, wordsApproximate };
}

/** `budget`: a caller that cannot wait (a server's request) asks for less work and rougher word counts. */
export function summarize(diff: ChapterDiff, budget = BUDGET): DiffSummary {
  // A whole added or removed subchapter is one change, whatever is in it.
  const whole = new Set(
    diff.subchapters.filter((s) => s.status === 'added' || s.status === 'removed').map((s) => s.id),
  );
  const inWhole = new Set<string>();
  for (const s of diff.subchapters) {
    if (!whole.has(s.id)) continue;
    for (const id of s.blockIds) inWhole.add(id);
  }
  // The chapter's own data are each a change, of no subchapter.
  let changes = [diff.name, diff.description, diff.mainModel].filter(Boolean).length;
  const worded: BlockEntry[] = [];
  for (const block of diff.blocks) {
    if (block.status === 'unchanged') continue;
    if (!inWhole.has(block.id) || (block.status !== 'added' && block.status !== 'removed')) changes += 1;
    if (block.status !== 'moved') worded.push(block);
  }
  for (const s of diff.subchapters) {
    changes += whole.has(s.id) ? 1 : [s.moved, s.model, s.mainArea].filter(Boolean).length;
  }
  const subchapters = diff.subchapters.filter((s) => s.status !== 'same').length;
  return { changes, subchapters, ...countWords(worded, budget) };
}
