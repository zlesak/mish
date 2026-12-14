// The seed content of the staging-like stack (D8, M2-14): three synthetic models, two chapters over them and two
// quizzes of the first chapter (M3-12: one with all six question types, the texture question over a seed model, and
// one with a 1-minute limit for the expiry of exit-m3), and (V11-11, ADR 0007 R60–R62) alice's group „1. ročník
// (ukázka)“ with bart and a third chapter readable only by that group (erik, in no group, gets 404). Guides
// are part of the release (apps/shell/public/docs, M2-13), so they need no seeding; seed.ts only checks they answer.
// Names end in "(ukázka)" so seeded content is recognisable on a shared stack and found again by name (idempotent).
import {
  areasCsv,
  bandsTexture,
  cylinder,
  gradientTexture,
  parametricObj,
  png,
  sphere,
  torus,
  type Rgb,
} from './synthetic.ts';

export interface SeedFile {
  name: string;
  type: string;
  bytes: Buffer;
}

export interface SeedModel {
  key: 'koule' | 'valec' | 'anuloid';
  name: string;
  obj: SeedFile;
  mainTexture: SeedFile;
  areas: { texture: SeedFile; csv: SeedFile; names: readonly string[] };
}

const BANDS: readonly Rgb[] = [
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
];

function model(
  key: SeedModel['key'],
  name: string,
  surface: (u: number, v: number) => readonly [number, number, number],
  hue: number,
  areaNames: readonly [string, string, string],
): SeedModel {
  return {
    key,
    name,
    obj: { name: `${key}.obj`, type: 'model/obj', bytes: Buffer.from(parametricObj(key, surface), 'utf8') },
    mainTexture: { name: `${key}.png`, type: 'image/png', bytes: gradientTexture(hue) },
    areas: {
      texture: { name: `${key}-oblasti.png`, type: 'image/png', bytes: bandsTexture(BANDS) },
      csv: {
        name: `${key}-oblasti.csv`,
        type: 'text/csv',
        bytes: Buffer.from(areasCsv(areaNames.map((n, i) => ({ colour: BANDS[i]!, name: n }))), 'utf8'),
      },
      names: areaNames,
    },
  };
}

export const SEED_MODELS: readonly SeedModel[] = [
  model('koule', 'Koule (ukázka)', sphere, 0.0, ['Horní pól', 'Rovník', 'Dolní pól']),
  model('valec', 'Válec (ukázka)', cylinder, 0.35, ['Horní konec', 'Střed', 'Dolní konec']),
  model('anuloid', 'Anuloid (ukázka)', torus, 0.7, ['Vnější okraj', 'Horní plocha', 'Vnitřní okraj']),
];

/**
 * The chapter picture: a small schematic drawing as a PNG file. The seed uploads it (`uploadChapterImage`) and the
 * chapter block carries the returned `imageId` (CH-033, R58; a data URL in a chapter save is refused, #234 T4).
 * seed.ts checks that the stored chapter has an id and no data URL (V11-11 Done-list mutant). Its `alt` is required
 * content, not decoration: the e2e sweep fails a content image without a text (M2-14 mutant).
 */
export const SEED_IMAGE = {
  file: {
    name: 'schema-koule.png',
    type: 'image/png',
    bytes: png(96, 64, (x, y) => {
      const dx = (x - 48) / 40;
      const dy = (y - 32) / 26;
      return dx * dx + dy * dy <= 1 ? [200, 120 + Math.round(y * 1.5), 90] : [245, 245, 240];
    }),
  } satisfies SeedFile,
  alt: 'Schéma koule: oválný průřez s vyznačeným rovníkem',
  caption: 'Průřez koulí (schéma)',
};

export interface SeededModelRef {
  id: string;
  /** Id of its areas texture (the area links of a chapter point at it). */
  areasTextureId: string;
  /** The stable ids of that texture's areas by colour (lower case, ADR 0009 R88): links and keys name areas by id. */
  areaIds: Readonly<Record<string, string>>;
}

/** The stable id of the seeded model's area of `colour`; a colour the model does not have is a seed bug. */
export function areaIdOf(model: SeededModelRef, colour: string): string {
  const id = model.areaIds[colour.toLowerCase()];
  if (!id) throw new Error(`seed: model ${model.id} has no area ${colour}`);
  return id;
}

const header = (id: string, level: 1 | 2, text: string) => ({ id, type: 'header', data: { text, level } });
const paragraph = (id: string, text: string) => ({ id, type: 'paragraph', data: { text } });
const areaLink = (model: SeededModelRef, colour: string, text: string) =>
  `<mark class="texture-link" data-model-id="${model.id}" data-texture-id="${model.areasTextureId}" ` +
  `data-area-id="${areaIdOf(model, colour)}">${text}</mark>`;

export interface SeedGroup {
  key: 'rocnik';
  name: string;
  description: string;
  /** Logins of the test realm's students; each must be known to the API (signed in once) before it is added (R61). */
  members: readonly string[];
}

/** alice's manual group (CRS-014) with bart; erik stays outside every group (R68), as the e2e and exit-v11 expect. */
export const SEED_GROUPS: readonly SeedGroup[] = [
  {
    key: 'rocnik',
    name: '1. ročník (ukázka)',
    description: 'Ukázková skupina seed dat: student bart. Kapitola „Kapitola pro skupinu (ukázka)“ je jen pro ni.',
    members: ['bart'],
  },
];

export interface SeedChapter {
  key: 'tvary' | 'anuloid' | 'skupina';
  name: string;
  /** `imageId` is the id of the uploaded SEED_IMAGE (only chapters with `withImage` get a real one). */
  input: (models: Record<SeedModel['key'], SeededModelRef>, imageId: string) => Record<string, unknown>;
  /** The seed uploads SEED_IMAGE before it creates the chapter. */
  withImage?: true;
  /** Readable only by this group: after publishing, its grants are exactly one grant to the group (CRS-016). */
  onlyForGroup?: SeedGroup['key'];
}

export const SEED_CHAPTERS: readonly SeedChapter[] = [
  {
    key: 'tvary',
    name: 'Základní tvary (ukázka)',
    withImage: true,
    input: (m, imageId) => ({
      name: 'Základní tvary (ukázka)',
      description: 'Ukázková kapitola seed dat: koule a válec, odkaz na oblast a obrázek.',
      mainModelId: m.koule.id,
      subchapterModels: [{ headingBlockId: 'valec', modelId: m.valec.id }],
      content: {
        blocks: [
          header('koule', 1, 'Koule'),
          paragraph('k1', `Koule má ${areaLink(m.koule, '#00ff00', 'rovník')} a dva póly.`),
          {
            id: 'obrazek',
            type: 'image',
            data: { file: { imageId }, alt: SEED_IMAGE.alt, caption: SEED_IMAGE.caption },
          },
          header('valec', 1, 'Válec'),
          paragraph('v1', 'Válec připomíná tělo dlouhé kosti: dva konce a střed.'),
          header('valec-konce', 2, 'Konce'),
          paragraph('v2', `Na ${areaLink(m.valec, '#ff0000', 'horním konci')} začíná popis.`),
        ],
      },
    }),
  },
  {
    key: 'anuloid',
    name: 'Anuloid (ukázka)',
    input: (m) => ({
      name: 'Anuloid (ukázka)',
      description: 'Druhá ukázková kapitola: jeden model, seznam a odkaz na oblast.',
      mainModelId: m.anuloid.id,
      content: {
        blocks: [
          header('a', 1, 'Anuloid'),
          paragraph('a1', `Anuloid má ${areaLink(m.anuloid, '#ff0000', 'vnější okraj')} a vnitřní otvor.`),
          {
            id: 'a2',
            type: 'list',
            data: {
              style: 'unordered',
              items: [
                { content: 'vnější okraj', items: [] },
                { content: 'horní plocha', items: [] },
                { content: 'vnitřní okraj', items: [] },
              ],
            },
          },
        ],
      },
    }),
  },
  {
    key: 'skupina',
    name: 'Kapitola pro skupinu (ukázka)',
    onlyForGroup: 'rocnik',
    input: (m) => ({
      name: 'Kapitola pro skupinu (ukázka)',
      description: 'Kapitola zpřístupněná jen skupině „1. ročník (ukázka)“: člen ji čte, student mimo skupinu ne.',
      mainModelId: m.valec.id,
      content: {
        blocks: [
          header('s', 1, 'Válec pro skupinu'),
          paragraph('s1', `Tuto kapitolu vidí jen členové skupiny. Válec má ${areaLink(m.valec, '#00ff00', 'střed')}.`),
        ],
      },
    }),
  },
];

const choice = (itemId: string, text: string) => ({ itemId, text });

export interface SeedQuiz {
  key: 'tvary' | 'na-cas';
  name: string;
  input: (
    models: Record<SeedModel['key'], SeededModelRef>,
    chapters: Record<'tvary', { id: string }>,
  ) => Record<string, unknown>;
}

/**
 * Two quizzes of "Základní tvary (ukázka)" (PLAN-M3 §5.3). The item ids in the input are temporary: the server mints its
 * own random ones and maps the key onto them (QZ-037), so the author's order never reaches a student (R41). The texture
 * question points at the areas texture of the sphere and its band "Rovník" (#00ff00, data.ts BANDS[1]).
 */
export const SEED_QUIZZES: readonly SeedQuiz[] = [
  {
    key: 'tvary',
    name: 'Kvíz: základní tvary (ukázka)',
    input: (m, c) => ({
      name: 'Kvíz: základní tvary (ukázka)',
      description: 'Ukázkový kvíz seed dat: jedna otázka od každého ze šesti typů, včetně kliknutí do modelu koule.',
      chapterId: c.tvary.id,
      timeLimit: 20,
      maxAttempts: null,
      showCorrectAnswers: true,
      questions: [
        {
          type: 'SINGLE_CHOICE',
          questionText: 'Kolik pólů má koule z ukázky?',
          points: 1,
          options: [choice('a', 'Jeden'), choice('b', 'Dva'), choice('c', 'Žádný')],
          key: { type: 'SINGLE_CHOICE', correctItemId: 'b' },
        },
        {
          type: 'MULTIPLE_CHOICE',
          questionText: 'Které části má válec z ukázky?',
          points: 2,
          options: [
            choice('a', 'Horní konec'),
            choice('b', 'Rovník'),
            choice('c', 'Střed'),
            choice('d', 'Dolní konec'),
          ],
          key: { type: 'MULTIPLE_CHOICE', correctItemIds: ['a', 'c', 'd'] },
        },
        {
          type: 'OPEN_TEXT',
          questionText: 'Jak se jmenuje čára, která dělí kouli na dvě poloviny?',
          points: 1,
          key: { type: 'OPEN_TEXT', acceptableAnswers: ['rovník'], exactMatch: false },
        },
        {
          type: 'MATCHING',
          questionText: 'Přiřaďte k tvaru jeho oblast.',
          points: 2,
          leftItems: [choice('l1', 'Koule'), choice('l2', 'Válec'), choice('l3', 'Anuloid')],
          rightItems: [choice('r1', 'Rovník'), choice('r2', 'Střed'), choice('r3', 'Vnitřní okraj')],
          key: { type: 'MATCHING', correctMatches: { l1: 'r1', l2: 'r2', l3: 'r3' } },
        },
        {
          type: 'ORDERING',
          questionText: 'Seřaďte oblasti koule shora dolů.',
          points: 2,
          items: [choice('o1', 'Horní pól'), choice('o2', 'Rovník'), choice('o3', 'Dolní pól')],
          key: { type: 'ORDERING', correctOrder: ['o1', 'o2', 'o3'] },
        },
        {
          type: 'TEXTURE_CLICK',
          questionText: 'Označte na modelu koule rovník.',
          points: 3,
          modelId: m.koule.id,
          textureId: m.koule.areasTextureId,
          key: { type: 'TEXTURE_CLICK', areaId: areaIdOf(m.koule, '#00ff00') },
        },
      ],
    }),
  },
  {
    key: 'na-cas',
    name: 'Krátký kvíz na čas (ukázka)',
    input: (_m, c) => ({
      name: 'Krátký kvíz na čas (ukázka)',
      description: 'Ukázkový kvíz s limitem 1 minuta: po vypršení server pokus uzavře z uložených odpovědí.',
      chapterId: c.tvary.id,
      timeLimit: 1,
      maxAttempts: null,
      showCorrectAnswers: false,
      questions: [
        {
          type: 'SINGLE_CHOICE',
          questionText: 'Má anuloid otvor uprostřed?',
          points: 1,
          options: [choice('a', 'Ano'), choice('b', 'Ne')],
          key: { type: 'SINGLE_CHOICE', correctItemId: 'a' },
        },
        {
          type: 'OPEN_TEXT',
          questionText: 'Napište název tvaru, který připomíná pneumatiku.',
          points: 1,
          key: { type: 'OPEN_TEXT', acceptableAnswers: ['anuloid'], exactMatch: false },
        },
      ],
    }),
  },
];
