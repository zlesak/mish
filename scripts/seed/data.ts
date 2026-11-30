// The seed content of the staging-like stack (D8, M2-14): three synthetic models and two chapters over them. Guides
// are part of the release (apps/shell/public/docs, M2-13), so they need no seeding; seed.ts only checks they answer.
// Names end in "(ukázka)" so seeded content is recognisable on a shared stack and found again by name (idempotent).
import {
  areasCsv,
  bandsTexture,
  cylinder,
  gradientTexture,
  parametricObj,
  png,
  pngDataUrl,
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
 * The chapter picture: a small schematic drawing as a PNG data URL (v1 keeps images inside the document, #49). Its
 * `alt` is required content, not decoration: the e2e sweep fails a content image without a text (M2-14 mutant).
 */
export const SEED_IMAGE = {
  url: pngDataUrl(
    png(96, 64, (x, y) => {
      const dx = (x - 48) / 40;
      const dy = (y - 32) / 26;
      return dx * dx + dy * dy <= 1 ? [200, 120 + Math.round(y * 1.5), 90] : [245, 245, 240];
    }),
  ),
  alt: 'Schéma koule: oválný průřez s vyznačeným rovníkem',
  caption: 'Průřez koulí (schéma)',
};

export interface SeededModelRef {
  id: string;
  /** Id of its areas texture (the area links of a chapter point at it). */
  areasTextureId: string;
}

const header = (id: string, level: 1 | 2, text: string) => ({ id, type: 'header', data: { text, level } });
const paragraph = (id: string, text: string) => ({ id, type: 'paragraph', data: { text } });
const areaLink = (model: SeededModelRef, colour: string, text: string) =>
  `<mark class="texture-link" data-model-id="${model.id}" data-texture-id="${model.areasTextureId}" ` +
  `data-color="${colour}">${text}</mark>`;

export interface SeedChapter {
  key: 'tvary' | 'anuloid';
  name: string;
  input: (models: Record<SeedModel['key'], SeededModelRef>) => Record<string, unknown>;
}

export const SEED_CHAPTERS: readonly SeedChapter[] = [
  {
    key: 'tvary',
    name: 'Základní tvary (ukázka)',
    input: (m) => ({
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
            data: { file: { url: SEED_IMAGE.url }, alt: SEED_IMAGE.alt, caption: SEED_IMAGE.caption },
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
];
