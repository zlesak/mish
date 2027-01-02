// The numbers of a summary. It compares the words of every changed block, so it costs what showing all of them would.
import { blockDetail } from './detail.js';
import type { ChapterDiff, DiffSummary } from './types.js';

export function summarize(diff: ChapterDiff): DiffSummary {
  // A whole added or removed subchapter is one change, whatever is in it.
  const whole = new Set(
    diff.subchapters.filter((s) => s.status === 'added' || s.status === 'removed').map((s) => s.id),
  );
  const inWhole = new Set<string>();
  for (const s of diff.subchapters) {
    if (!whole.has(s.id)) continue;
    for (const id of s.blockIds) inWhole.add(id);
  }
  let changes = diff.name ? 1 : 0;
  let wordsAdded = 0;
  let wordsRemoved = 0;
  for (const block of diff.blocks) {
    if (block.status === 'unchanged') continue;
    if (!inWhole.has(block.id) || (block.status !== 'added' && block.status !== 'removed')) changes += 1;
    if (block.status === 'moved') continue;
    const detail = blockDetail(block);
    wordsAdded += detail.wordsAdded;
    wordsRemoved += detail.wordsRemoved;
  }
  for (const s of diff.subchapters) {
    changes += whole.has(s.id) ? 1 : [s.moved, s.model, s.mainArea].filter(Boolean).length;
  }
  const subchapters = diff.subchapters.filter((s) => s.status !== 'same').length;
  return { changes, subchapters, wordsAdded, wordsRemoved };
}
