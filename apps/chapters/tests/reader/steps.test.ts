import { describe, expect, it } from 'vitest';
import type { ChapterContent } from '@mish/content';
import { readingSteps, resumeStepId, stepIndexOf } from '../../src/reader/steps';

const h = (id: string, level: 1 | 2 | 3 | 4, text: string) => ({ id, type: 'header' as const, data: { text, level } });
const p = (id: string, text: string) => ({ id, type: 'paragraph' as const, data: { text } });

const content: ChapterContent = {
  blocks: [
    p('intro', 'Úvod kapitoly'),
    h('s1', 1, 'Hlavice a <b>krček</b>'),
    p('p1', 'Text 1'),
    h('s1a', 2, 'Hlavice'),
    p('p1a', 'Text 1a'),
    h('s2', 1, 'Chocholíky'),
    h('s2a', 2, 'Velký chocholík'),
    h('s2b', 3, 'Úpony'),
    h('s3', 1, 'Tělo kosti'),
    p('p3', 'Text 3'),
  ],
};
const input = {
  name: 'Stehenní kost',
  content,
  mainModelId: 'femur',
  subchapterModels: [{ headingBlockId: 's3', modelId: 'tibia' }],
};

describe('reading steps from the outline (CH-015, CH-018–CH-020)', () => {
  it('subchapters are the level-1 headings; level 2–4 are their sections, not steps', () => {
    const steps = readingSteps(input);
    expect(steps.map((s) => s.id)).toEqual([null, 's1', 's2', 's3']);
    expect(steps.map((s) => s.title)).toEqual(['Stehenní kost', 'Hlavice a krček', 'Chocholíky', 'Tělo kosti']);
    expect(steps[2]!.sections.map((s) => [s.id, s.level])).toEqual([
      ['s2a', 2],
      ['s2b', 3],
    ]);
    expect(steps[1]!.blocks.map((b) => b.id)).toEqual(['s1', 'p1', 's1a', 'p1a']);
  });

  it('blocks before the first subchapter are an introduction titled by the chapter; none, no introduction', () => {
    expect(readingSteps(input)[0]!.blocks.map((b) => b.id)).toEqual(['intro']);
    const noIntro = readingSteps({ ...input, content: { blocks: content.blocks.slice(1) } });
    expect(noIntro[0]!.id).toBe('s1');
  });

  it('the model of a step is its subchapter model, else the main model (CH-020)', () => {
    expect(readingSteps(input).map((s) => s.modelId)).toEqual(['femur', 'femur', 'femur', 'tibia']);
  });

  it('a subchapter model keyed by a level-2 heading is ignored (the server only maps level 1)', () => {
    const steps = readingSteps({ ...input, subchapterModels: [{ headingBlockId: 's2a', modelId: 'patella' }] });
    expect(steps.map((s) => s.modelId)).not.toContain('patella');
  });

  it('a chapter without content is one empty step; without headings one step with every block', () => {
    expect(readingSteps({ ...input, content: undefined })).toEqual([
      { id: null, title: 'Stehenní kost', modelId: 'femur', sections: [], blocks: [] },
    ]);
    expect(readingSteps({ ...input, content: { blocks: [p('a', 'x'), p('b', 'y')] } })[0]!.blocks).toHaveLength(2);
  });
});

describe('?subchapter= in the URL', () => {
  const steps = readingSteps(input);
  it('names the step by its heading id', () => expect(stepIndexOf(steps, 's3')).toBe(3));
  it('an unknown, a non-subchapter or no id is the start, not an error', () => {
    expect(stepIndexOf(steps, 'gone')).toBe(0);
    expect(stepIndexOf(steps, 's2a')).toBe(0);
    expect(stepIndexOf(steps, null)).toBe(0);
  });
});

describe('CH-031: where a chapter opens without ?subchapter=', () => {
  const steps = readingSteps(input);
  it('CH-031: on the last subchapter of the progress when the content still has it', () => {
    expect(resumeStepId(steps, 's3')).toBe('s3');
  });
  it('CH-031: a deleted one, a level-2 heading, nothing stored: no target (the start of the chapter)', () => {
    expect(resumeStepId(steps, 'gone')).toBeNull();
    expect(resumeStepId(steps, 's2a')).toBeNull();
    expect(resumeStepId(steps, null)).toBeNull();
    expect(resumeStepId(steps, undefined)).toBeNull();
  });
});
