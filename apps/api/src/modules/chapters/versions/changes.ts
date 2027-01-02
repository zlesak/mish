import type { ChapterContent, MainArea } from '@mish/content';
import { compareChapters, summarize, type DiffSummary } from '@mish/content/compare';
import type { SubchapterModel } from '../chapter';

/**
 * How much work the word counts of a save may take. The comparison is synchronous and holds the whole API while it
 * runs, so a tenth of the library's default: ordinary saves are counted exactly, large rewrites roughly
 * (`wordsApproximate`). The budget bounds the exact word comparison only; reading both states grows with their size,
 * which the content limits bound: a few tenths of a second on a chapter full of text, about a second on one full of
 * tables (hundreds of thousands of cells).
 */
const SAVE_BUDGET = 20_000_000;

interface State {
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly mainModelId?: string | null | undefined;
  readonly content: ChapterContent;
  readonly subchapterModels: readonly SubchapterModel[];
  readonly mainAreas?: readonly MainArea[] | undefined;
}

const side = ({ name, description, mainModelId, content, subchapterModels, mainAreas = [] }: State) => ({
  name,
  description: description ?? '',
  mainModelId: mainModelId ?? '',
  content,
  mainAreas,
  subchapterModels: Object.fromEntries(subchapterModels.map((s) => [s.headingBlockId, s.modelId])),
});

/** CH-079: what a save changes, to be stored with the state it makes. */
export const saveChanges = (before: State, after: State): DiffSummary =>
  summarize(compareChapters(side(before), side(after)), SAVE_BUDGET);
