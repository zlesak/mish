// The seeded chapter of the e2e stack (M2-8): what the warm-up creates for `seed:chapter` (lib/seeding.ts) and what
// the chapters specs read. Pure (no Playwright), so specs, steps and the seeder share the same names and ids.
// Subchapters are level-1 headings (CH-015): 1 on the seeded model with an area link, 2 and 3 with "chocholík" once
// each (3 on its own model), 4 on a model that is unpublished after the chapter was published, so a student sees
// "Model teď není dostupný" there (#50). Subchapter 2 has a picture with its alt (the sweep checks it, M2-14).
import { SEED_IMAGE } from '../../scripts/seed/data.ts';
import { AREAS } from './models';

export const SEED_CHAPTER_NAME = 'Ukázková kapitola (e2e)';
/** The model of subchapter 3 (published) and of subchapter 4 (unpublished after publishing the chapter). */
export const SEED_CHAPTER_MODELS = {
  second: 'Ukázková koule – podkapitola (e2e)',
  draft: 'Ukázková koule – koncept (e2e)',
} as const;
export const SEED_SUBCHAPTERS = ['Hlavice a krček', 'Trochantery', 'Tělo kosti', 'Kolenní konec'] as const;
/** Heading block ids of the subchapters (the `?podkapitola=` values). */
export const SEED_SUBCHAPTER_IDS = ['s1', 's2', 's3', 's4'] as const;
/** Text of subchapter 4 (readable although its model is not available). */
export const SEED_SUBCHAPTER_4_TEXT = 'Distální konec nese dva kondyly.';

/** The area the link in subchapter 1 points at: the first row of the fixture's areas CSV (koule-oblasti.csv). */
export const SEED_AREA = { name: AREAS[0], color: '#ff0000' } as const;
/** Text of that area link (not a hit of the search "chocholik"). */
export const SEED_AREA_LINK_TEXT = 'svalový úpon';

const header = (id: string, level: 1 | 2, text: string) => ({ id, type: 'header', data: { text, level } });
const paragraph = (id: string, text: string) => ({ id, type: 'paragraph', data: { text } });

/** `ChapterInput` of the seeded chapter, over the seeded model and the two models the seeder adds. */
export function seedChapterInput(models: {
  /** The seeded model, its areas texture and the stable id of SEED_AREA in it (ADR 0009 R88, CH-037). */
  main: { id: string; areasTextureId: string; areaId: string };
  second: string;
  draft: string;
  /** Id of the uploaded SEED_IMAGE (lib/seeding.ts uploads it first). */
  imageId: string;
}) {
  const link =
    `<mark class="texture-link" data-model-id="${models.main.id}" data-texture-id="${models.main.areasTextureId}" ` +
    `data-area-id="${models.main.areaId}">${SEED_AREA_LINK_TEXT}</mark>`;
  const [s1, s2, s3, s4] = SEED_SUBCHAPTER_IDS;
  return {
    name: SEED_CHAPTER_NAME,
    description: 'Kapitola, kterou e2e sada vytváří na začátku běhu.',
    mainModelId: models.main.id,
    subchapterModels: [
      { headingBlockId: s3, modelId: models.second },
      { headingBlockId: s4, modelId: models.draft },
    ],
    content: {
      blocks: [
        header(s1, 1, SEED_SUBCHAPTERS[0]),
        paragraph('p1', `Kulovitá hlavice nese ${link} pro silné svaly kyčle.`),
        header('s1a', 2, 'Krček'),
        paragraph('p1a', 'Krček spojuje hlavici s tělem kosti.'),
        header(s2, 1, SEED_SUBCHAPTERS[1]),
        paragraph('p2', 'Laterálně leží velký chocholík (trochanter major).'),
        // A picture with its text (M2-14): the route sweep fails a content image without alt (axe takes alt="" as
        // decoration), so the seeded chapter keeps that check honest.
        {
          id: 'img2',
          type: 'image',
          data: { file: { imageId: models.imageId }, alt: SEED_IMAGE.alt, caption: SEED_IMAGE.caption },
        },
        header(s3, 1, SEED_SUBCHAPTERS[2]),
        paragraph('p3', 'Mediálně a dorzálně je malý Chocholík, tělo je mírně prohnuté.'),
        header(s4, 1, SEED_SUBCHAPTERS[3]),
        paragraph('p4', SEED_SUBCHAPTER_4_TEXT),
      ],
    },
  };
}
