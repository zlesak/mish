// The reading steps of a chapter (#48, #50, boards KDetail and KNavVarianty E): one subchapter on screen at a time,
// moved through by the progress bar, "Obsah kapitoly" and Předchozí / Další podkapitola. The steps come from the
// outline of @mish/content, the same one the editor and the server use: a subchapter is a level-1 heading, identified
// by its block id (which survives renames and moves), with its level-2–4 headings as sections; the model of a
// subchapter is its entry in `subchapterModels`, which the server accepts only for level-1 headings (CH-015), and the
// chapter's main model otherwise (CH-020). Blocks before the first subchapter are an introduction step.
import { buildOutline, plainText, type ChapterContent, type ContentBlock, type OutlineSection } from '@mish/content';

export interface ReadingStep {
  /** Block id of the subchapter's heading; `null` for the introduction (no URL parameter). */
  id: string | null;
  title: string;
  /** Model on screen while reading this step. */
  modelId: string | null;
  /** Level-2–4 headings of the subchapter (CH-019): entries under the subchapter in "Obsah kapitoly". */
  sections: OutlineSection[];
  blocks: ContentBlock[];
}

export interface StepInput {
  name: string;
  content: ChapterContent | undefined;
  mainModelId: string | undefined;
  subchapterModels: readonly { headingBlockId: string; modelId: string }[] | undefined;
}

/** The chapter as reading steps; a chapter with no content at all is one empty step. */
export function readingSteps({ name, content, mainModelId, subchapterModels = [] }: StepInput): ReadingStep[] {
  const blocks = Array.isArray(content?.blocks) ? content.blocks : [];
  const byId = new Map(blocks.map((b) => [b.id, b] as const));
  const pick = (ids: readonly string[]) => ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  const models = Object.fromEntries(subchapterModels.map((s) => [s.headingBlockId, s.modelId]));
  const outline = buildOutline({ blocks }, models);
  const main = mainModelId ?? null;
  const steps: ReadingStep[] = [];
  if (outline.introBlockIds.length > 0 || outline.subchapters.length === 0)
    steps.push({ id: null, title: name, modelId: main, sections: [], blocks: pick(outline.introBlockIds) });
  for (const sub of outline.subchapters)
    steps.push({
      id: sub.id,
      title: sub.title,
      modelId: sub.modelId ?? main,
      sections: sub.sections,
      blocks: pick(sub.blockIds),
    });
  return steps;
}

/** The step a `?podkapitola=` value names; an unknown or missing id is the start of the chapter (no error). */
export function stepIndexOf(steps: readonly ReadingStep[], subchapterId: string | null): number {
  if (!subchapterId) return 0;
  const index = steps.findIndex((s) => s.id === subchapterId);
  return index < 0 ? 0 : index;
}

/** The heading text of a block, for labels (inline HTML reduced to text). */
export const headingText = (html: string): string => plainText(html).trim();

/**
 * CH-031: the step to open a chapter on when the URL names none: the last subchapter of the stored progress, if the
 * content still has it (a deleted one starts the chapter from its beginning), else `null`.
 */
export function resumeStepId(
  steps: readonly ReadingStep[],
  lastSubchapterId: string | null | undefined,
): string | null {
  if (!lastSubchapterId) return null;
  return steps.some((s) => s.id === lastSubchapterId) ? lastSubchapterId : null;
}
