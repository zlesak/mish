// The seeded chapter of the e2e stack (M2-8): what the warm-up creates for `seed:chapter` (lib/seeding.ts) and what
// the chapters specs read. Pure (no Playwright), so specs, steps and the seeder share the same names and ids.
// Subchapters are level-1 headings (CH-015): 1 on the seeded model with an area link, 2 and 3 with "chocholík" once
// each (3 on its own model), 4 on a model that is unpublished after the chapter was published, so a student sees
// "Model teď není dostupný" there (#50).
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
  main: { id: string; areasTextureId: string };
  second: string;
  draft: string;
}) {
  const link =
    `<mark class="texture-link" data-model-id="${models.main.id}" data-texture-id="${models.main.areasTextureId}" ` +
    `data-color="${SEED_AREA.color}">${SEED_AREA_LINK_TEXT}</mark>`;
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
        header(s3, 1, SEED_SUBCHAPTERS[2]),
        paragraph('p3', 'Mediálně a dorzálně je malý Chocholík, tělo je mírně prohnuté.'),
        header(s4, 1, SEED_SUBCHAPTERS[3]),
        paragraph('p4', SEED_SUBCHAPTER_4_TEXT),
      ],
    },
  };
}
