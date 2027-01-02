// @mish/content/compare: the difference between two states of a chapter (CH-042). A separate entry point, so the
// reader's route does not download it. `compareChapters` says which blocks differ; `blockDetail` compares the words of
// one of them; `takeOlder` puts the older state back into a draft.
export { MAX_CELLS } from './align.js';
export { compareChapters, isSameChapter } from './chapter.js';
export { blockDetail } from './detail.js';
export { MAX_SIMILAR } from './parts.js';
export { summarize } from './summary.js';
export { takeAllOlder, takeOlder, type TakeTarget } from './take.js';
export type * from './types.js';
export { diffInline } from './words.js';
