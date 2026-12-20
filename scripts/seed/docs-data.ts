// The docs dataset (#488): content for the guide screenshots on a fresh, dedicated stack (`seed.ts --dataset docs`,
// runbook docs/runbooks/guide-screenshots.md). Unlike the staging seed (data.ts) it is realistic: Czech anatomy of the
// femur, named teachers and a class of students whose reading, area picks and quiz results fill the analytics views.
//
// The model is a real femur scan that never enters this public repository: its files (OBJ, main texture, two areas
// textures and their CSVs) are read at seed time from the folder in MISH_DOCS_ASSETS. This file therefore names areas
// only by their Latin name; colours and area ids come from the CSVs and the server at run time. Personas exist only in
// the test realm of the docs stack (docs-personas.ts imports them); their password comes from DOCS_PASSWORD.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { SeedFile } from './data.ts';
import { png, type Rgb } from './synthetic.ts';

/** The folder with the femur files (never committed). */
export const DOCS_ASSETS_ENV = 'MISH_DOCS_ASSETS';
/** The password of every docs persona in the docs stack's test realm (never written to a file). */
export const DOCS_PASSWORD_ENV = 'DOCS_PASSWORD';

export type DocsRole = 'teacher' | 'admin' | 'student';

export interface DocsPersona {
  /** Keycloak username: lower-case letters only (the screenshot config's `signInAs` accepts nothing else). */
  login: string;
  firstName: string;
  lastName: string;
  role: DocsRole;
  /** A member of the class group (students only; one student stays outside for the join-by-code guide). */
  inGroup?: true;
}

const student = (login: string, firstName: string, lastName: string, inGroup = true): DocsPersona =>
  inGroup
    ? { login, firstName, lastName, role: 'student', inGroup: true }
    : { login, firstName, lastName, role: 'student' };

export const DOCS_PERSONAS: readonly DocsPersona[] = [
  { login: 'horakova', firstName: 'MUDr. Jana', lastName: 'Horáková', role: 'teacher' },
  { login: 'svoboda', firstName: 'doc. MUDr. Petr', lastName: 'Svoboda, Ph.D.', role: 'teacher' },
  { login: 'kral', firstName: 'Ing. Martin', lastName: 'Král', role: 'admin' },
  student('novakova', 'Tereza', 'Nováková'),
  student('dvorak', 'Jakub', 'Dvořák'),
  student('prochazkova', 'Eliška', 'Procházková'),
  student('cerny', 'Matěj', 'Černý'),
  student('vesela', 'Anna', 'Veselá'),
  student('horak', 'Lukáš', 'Horák'),
  student('markova', 'Kristýna', 'Marková'),
  student('pokorny', 'Ondřej', 'Pokorný'),
  student('nemcova', 'Barbora', 'Němcová'),
  student('krejci', 'Tomáš', 'Krejčí'),
  student('benesova', 'Natálie', 'Benešová'),
  student('fiala', 'Vojtěch', 'Fiala'),
  student('kucera', 'Adam', 'Kučera', false),
];

/** Who does what in the guides. */
export const DOCS_ROLES = {
  /** Owns the model, the chapters, the course, the quizzes and the group. */
  teacher: 'horakova',
  /** Co-owner of the course; the new owner offered in the owner-change guide. */
  coTeacher: 'svoboda',
  admin: 'kral',
  /** The student of the student guides: part-way through the course, one practice result. */
  student: 'novakova',
  /** In no group: joins by code in the group-join guide. */
  outsider: 'kucera',
} as const;

export const displayName = (p: DocsPersona) => `${p.firstName} ${p.lastName}`;
export const persona = (login: string): DocsPersona => {
  const found = DOCS_PERSONAS.find((p) => p.login === login);
  if (!found) throw new Error(`docs dataset: no persona ${login}`);
  return found;
};

export const DOCS_GROUP = {
  name: '1. ročník VL – kruh 3',
  description: 'Všeobecné lékařství, zimní semestr 2026/27. Praktická cvičení z anatomie, kruh 3.',
  members: DOCS_PERSONAS.filter((p) => p.inGroup).map((p) => p.login),
} as const;

// ---- The model ------------------------------------------------------------------------------------------------------

/** The femur files in MISH_DOCS_ASSETS. */
export const DOCS_ASSET_FILES = {
  obj: 'femur.obj',
  mainTexture: 'femur.1001.jpg',
  parts: [
    { key: 'parts1', texture: 'femur.1001-parts1.jpg', csv: 'femur.1001-parts1.csv' },
    { key: 'parts2', texture: 'femur.1001-parts2.jpg', csv: 'femur.1001-parts2.csv' },
  ],
} as const;

export type PartsKey = (typeof DOCS_ASSET_FILES.parts)[number]['key'];

/** Texture names as the viewer's "Textura modelu" field shows them. */
export const DOCS_TEXTURES: Readonly<Record<'main' | PartsKey, string>> = {
  main: 'Povrch preparátu',
  parts1: 'Výběžky a plochy',
  parts2: 'Části kosti',
};

/**
 * An area the first upload's CSV lists but the mask does not paint (a landmark the author meant to colour later). The
 * second chapter links to it; the seed then replaces the CSV with the real one, so that link breaks and the teacher's
 * overview shows the chapter under "Vyžaduje pozornost" (CH-039). The final model has exactly the CSVs of the folder.
 */
export const DOCS_PLANNED_AREA = { texture: 'parts1' as PartsKey, color: '#ffff80', name: 'tuberculum adductorium' };

export const DOCS_MODEL = {
  name: 'Stehenní kost (femur)',
  studentDescription:
    'Stehenní kost dospělého člověka, 3D sken anatomického preparátu. Textura „Výběžky a plochy“ ukazuje ' +
    'kostní výběžky, čáry a kloubní plochy, textura „Části kosti“ obě epifýzy a diafýzu. Model otáčejte myší, ' +
    'oblast vyberete v poli Oblasti modelu.',
  /** Measured on the scan: the long axis is x with the head at −x, the patellar surface and the intertrochanteric
   * line face +z. */
  orientation: { front: '+z', up: '-x' },
} as const;

export interface DocsArea {
  color: string;
  name: string;
}

export interface DocsAssets {
  obj: SeedFile;
  mainTexture: SeedFile;
  parts: Record<PartsKey, { texture: SeedFile; csv: SeedFile; areas: readonly DocsArea[] }>;
}

/** Areas of a `#rrggbb;name` CSV (the format FILE-010 parses; malformed lines are a broken asset folder). */
export function parseCsvAreas(text: string, file: string): DocsArea[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  return lines.flatMap((raw, i) => {
    const line = raw.trim();
    if (line === '') return [];
    const [color, name, ...rest] = line.split(';').map((s) => s.trim());
    if (rest.length > 0 || !/^#[0-9a-fA-F]{6}$/.test(color ?? '') || !name)
      throw new Error(`${file}: line ${i + 1} is not "#rrggbb;name"`);
    return [{ color: color!.toLowerCase(), name }];
  });
}

/** The CSV of `areas` (one `#rrggbb;name` line each). */
export const csvOf = (areas: readonly DocsArea[]) => areas.map((a) => `${a.color};${a.name}\n`).join('');

/**
 * Reads the femur files from MISH_DOCS_ASSETS. Without the variable, or with a file missing, the docs dataset stops
 * here with a message that says what to set: the model is never taken from the repository.
 */
export function loadDocsAssets(dir = process.env[DOCS_ASSETS_ENV]): DocsAssets {
  if (!dir)
    throw new Error(
      `the docs dataset needs the femur model: set ${DOCS_ASSETS_ENV} to the folder with ${DOCS_ASSET_FILES.obj}, ` +
        `${DOCS_ASSET_FILES.mainTexture} and the parts textures with their CSVs (docs/runbooks/guide-screenshots.md)`,
    );
  const file = (name: string, type: string): SeedFile => {
    const full = path.join(dir, name);
    if (!existsSync(full)) throw new Error(`${DOCS_ASSETS_ENV}=${dir} has no ${name}`);
    return { name, type, bytes: readFileSync(full) };
  };
  const obj = file(DOCS_ASSET_FILES.obj, 'model/obj');
  const mainTexture = file(DOCS_ASSET_FILES.mainTexture, 'image/jpeg');
  const parts = {} as DocsAssets['parts'];
  for (const p of DOCS_ASSET_FILES.parts) {
    const texture = file(p.texture, 'image/jpeg');
    const csv = file(p.csv, 'text/csv');
    parts[p.key] = { texture, csv, areas: parseCsvAreas(csv.bytes.toString('utf8'), p.csv) };
  }
  return { obj, mainTexture, parts };
}

/** Names in the dataset the asset folder's CSVs do not have (empty = the folder fits the dataset). */
export function missingAreaNames(assets: Pick<DocsAssets, 'parts'>): string[] {
  const used = referencedAreaNames();
  return (Object.keys(used) as PartsKey[]).flatMap((key) =>
    used[key].filter((name) => !assets.parts[key].areas.some((a) => a.name === name)).map((name) => `${key}: ${name}`),
  );
}

/** The seeded model as the chapters and quizzes need it: ids of its parts textures and of their areas by name. */
export interface DocsModelRef {
  id: string;
  textures: Readonly<Record<PartsKey, { id: string; areaIds: Readonly<Record<string, string>> }>>;
}

export function docsAreaId(model: DocsModelRef, texture: PartsKey, name: string): string {
  const id = model.textures[texture].areaIds[name];
  if (!id) throw new Error(`docs dataset: model ${model.id} has no area "${name}" in ${DOCS_TEXTURES[texture]}`);
  return id;
}

// ---- Chapters -------------------------------------------------------------------------------------------------------

const header = (id: string, text: string, level: 1 | 2 = 1) => ({ id, type: 'header', data: { text, level } });
const paragraph = (id: string, text: string) => ({ id, type: 'paragraph', data: { text } });
const list = (id: string, items: readonly string[]) => ({
  id,
  type: 'list',
  data: { style: 'unordered', items: items.map((content) => ({ content, items: [] })) },
});

type Link = (name: string, text: string, texture?: PartsKey) => string;

const linker =
  (model: DocsModelRef): Link =>
  (name, text, texture = 'parts1') =>
    `<mark class="texture-link" data-model-id="${model.id}" data-texture-id="${model.textures[texture].id}" ` +
    `data-area-id="${docsAreaId(model, texture, name)}">${text}</mark>`;

/** A schematic drawing of the femur for the first chapter (drawn in code: nothing of the scan is in it). */
export const DOCS_IMAGE = {
  file: {
    name: 'schema-stehenni-kosti.png',
    type: 'image/png',
    bytes: femurSchema(),
  } satisfies SeedFile,
  alt: 'Schéma stehenní kosti zepředu: kulovitá hlavice na krčku, velký a malý chocholík, dlouhé tělo a dva kondyly',
  caption: 'Stehenní kost, pohled zepředu (schéma)',
};

function femurSchema(): Buffer {
  const W = 480;
  const H = 260;
  const bone: Rgb = [226, 206, 170];
  const edge: Rgb = [140, 112, 76];
  const paper: Rgb = [250, 248, 243];
  const inCircle = (x: number, y: number, cx: number, cy: number, r: number) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  const inside = (x: number, y: number): boolean =>
    inCircle(x, y, 70, 78, 34) || // caput
    (x >= 78 && x <= 140 && Math.abs(y - (78 + (x - 78) * 0.75)) <= 18) || // collum
    inCircle(x, y, 150, 92, 30) || // trochanter major
    inCircle(x, y, 138, 152, 14) || // trochanter minor
    (x >= 130 && x <= 400 && y >= 104 && y <= 150) || // corpus
    inCircle(x, y, 410, 100, 30) || // condylus
    inCircle(x, y, 410, 154, 30);
  return png(W, H, (x, y) => {
    if (!inside(x, y)) return paper;
    const border = !inside(x - 2, y) || !inside(x + 2, y) || !inside(x, y - 2) || !inside(x, y + 2);
    return border ? edge : bone;
  });
}

export type DocsChapterKey = 'proximal' | 'body' | 'distal';

export interface DocsChapter {
  key: DocsChapterKey;
  name: string;
  /** Published (and granted to the group), or a draft the teacher is still writing ("Moje koncepty"). */
  state: 'published' | 'draft';
  /** Subchapter heading ids, in order (reading progress and analytics use them). */
  subchapters: readonly string[];
  withImage?: true;
  /** Links an area that the model no longer has once the seed fixes the CSV (DOCS_PLANNED_AREA). */
  linksPlannedArea?: true;
  /**
   * Blocks the first save leaves out: the chapter is created without them and saved again complete, so its history
   * has an earlier version to show and restore ("Historie verzí").
   */
  laterBlocks?: readonly string[];
  input: (model: DocsModelRef, imageId: string, planned: string | null) => Record<string, unknown>;
}

const CHAPTERS: readonly DocsChapter[] = [
  {
    key: 'proximal',
    name: 'Stehenní kost: proximální konec',
    state: 'published',
    subchapters: ['hlavice-a-krcek', 'trochantery', 'spojnice-trochanteru'],
    withImage: true,
    laterBlocks: ['p-fossa', 'l-spojnice'],
    input: (m, imageId) => {
      const a = linker(m);
      return {
        name: 'Stehenní kost: proximální konec',
        description: 'Hlavice, krček a oba chocholíky stehenní kosti a čáry, které je spojují.',
        mainModelId: m.id,
        content: {
          blocks: [
            header('hlavice-a-krcek', 'Hlavice a krček'),
            paragraph(
              'p-hlavice',
              `${a('caput femoris', 'Hlavice stehenní kosti (caput femoris)')} má tvar asi dvou třetin koule a ` +
                'kloubí se s jamkou pánevní kosti v kyčelním kloubu. Uprostřed hlavice je drobná jamka, ve které ' +
                'začíná vaz hlavice stehenní kosti.',
            ),
            paragraph(
              'p-krcek',
              `Hlavici nese ${a('collum femoris', 'krček (collum femoris)')}. S tělem kosti svírá ` +
                'kolodiafyzární úhel, u dospělého asi 125–130°. Menší úhel (coxa vara) i větší (coxa valga) mění ' +
                'zatížení kyčelního kloubu.',
            ),
            {
              id: 'obrazek-schema',
              type: 'image',
              data: { file: { imageId }, alt: DOCS_IMAGE.alt, caption: DOCS_IMAGE.caption },
            },
            header('trochantery', 'Velký a malý chocholík'),
            paragraph(
              'p-trochantery',
              `Na přechodu krčku v tělo vystupuje laterálně ${a('trochanter major', 'velký chocholík (trochanter major)')} ` +
                `a dorzomediálně ${a('trochanter minor', 'malý chocholík (trochanter minor)')}. Velký chocholík je ` +
                'hmatný na boku stehna a slouží jako orientační bod při vyšetření.',
            ),
            paragraph(
              'p-fossa',
              `Na mediální straně velkého chocholíku je ${a('fossa trochanterica', 'jáma pod chocholíkem (fossa trochanterica)')}, ` +
                'kam se upínají krátké zevní rotátory kyčle.',
            ),
            header('spojnice-trochanteru', 'Spojnice mezi chocholíky'),
            paragraph(
              'p-spojnice',
              `Vpředu spojuje oba chocholíky ${a('linea intertrochanterica', 'linea intertrochanterica')}, na kterou ` +
                `se upíná kloubní pouzdro kyčle. Vzadu je výrazný hřeben ${a('crista intertrochanterica', 'crista intertrochanterica')}.`,
            ),
            list('l-spojnice', ['vpředu: linea intertrochanterica', 'vzadu: crista intertrochanterica']),
          ],
        },
      };
    },
  },
  {
    key: 'body',
    name: 'Stehenní kost: tělo',
    state: 'published',
    subchapters: ['tvar-tela', 'linea-aspera', 'facies-poplitea'],
    linksPlannedArea: true,
    input: (m, _imageId, planned) => {
      const a = linker(m);
      const adductor = planned
        ? `<mark class="texture-link" data-model-id="${m.id}" data-texture-id="${m.textures[DOCS_PLANNED_AREA.texture].id}" ` +
          `data-area-id="${planned}">${DOCS_PLANNED_AREA.name}</mark>`
        : DOCS_PLANNED_AREA.name;
      return {
        name: 'Stehenní kost: tělo',
        description: 'Tělo stehenní kosti, drsná čára a podkolenní plocha.',
        mainModelId: m.id,
        content: {
          blocks: [
            header('tvar-tela', 'Tvar těla kosti'),
            paragraph(
              'p-telo',
              `${a('diaphysis femoris', 'Tělo stehenní kosti (diaphysis femoris)', 'parts2')} je dlouhé, mírně ` +
                `vpřed prohnuté a na průřezu přibližně trojboké. Navazuje na ${a('epiphysis proximalis', 'proximální epifýzu', 'parts2')} ` +
                `nahoře a ${a('epiphysis distalis', 'distální epifýzu', 'parts2')} dole.`,
            ),
            header('linea-aspera', 'Drsná čára (linea aspera)'),
            paragraph(
              'p-aspera',
              'Po zadní ploše těla probíhá drsná čára se dvěma pysky: ' +
                `${a('labium mediale lineae asperae', 'labium mediale')} a ${a('labium laterale lineae asperae', 'labium laterale')}. ` +
                'Upínají se na ně přitahovače stehna a vnitřní hlava čtyřhlavého svalu.',
            ),
            paragraph(
              'p-gluteal',
              `Nahoře se laterální pysk rozšiřuje v ${a('tuberositas glutealis', 'drsnatinu hýžďovou (tuberositas glutealis)')} ` +
                `pro velký sval hýžďový, mediálně od ní běží ${a('linea pectinea', 'linea pectinea')} pro sval hřebenový.`,
            ),
            header('facies-poplitea', 'Podkolenní plocha'),
            paragraph(
              'p-poplitea',
              `Dole se pysky rozbíhají v ${a('linea supracondylaris medialis', 'mediální')} a ` +
                `${a('linea supracondylaris lateralis', 'laterální suprakondylickou čáru')} a ohraničují ` +
                `${a('facies poplitea', 'podkolenní plochu (facies poplitea)')}, dno podkolenní jámy.`,
            ),
            paragraph(
              'p-adductor',
              `Mediální suprakondylická čára končí hrbolkem ${adductor}, na který se upíná šlacha velkého přitahovače.`,
            ),
          ],
        },
      };
    },
  },
  {
    key: 'distal',
    name: 'Stehenní kost: distální konec',
    state: 'draft',
    subchapters: ['kondyly', 'epikondyly', 'facies-patellaris'],
    input: (m) => {
      const a = linker(m);
      return {
        name: 'Stehenní kost: distální konec',
        description: 'Kondyly, epikondyly a kloubní plocha pro čéšku.',
        mainModelId: m.id,
        content: {
          blocks: [
            header('kondyly', 'Kondyly'),
            paragraph(
              'p-kondyly',
              `Distální konec tvoří dva kloubní hrboly, ${a('condylus medialis', 'condylus medialis')} a ` +
                `${a('condylus lateralis', 'condylus lateralis')}. Vzadu je odděluje ` +
                `${a('fossa intercondylaris', 'mezihrbolová jáma (fossa intercondylaris)')} se začátky zkřížených vazů.`,
            ),
            header('epikondyly', 'Epikondyly'),
            paragraph(
              'p-epikondyly',
              `Nad kondyly vystupují ${a('epicondylus medialis', 'epicondylus medialis')} a ` +
                `${a('epicondylus lateralis', 'epicondylus lateralis')}, začátky postranních vazů kolena.`,
            ),
            header('facies-patellaris', 'Plocha pro čéšku'),
            paragraph(
              'p-patellaris',
              `Vpředu spojuje oba kondyly ${a('facies patellaris', 'facies patellaris')}, kloubní plocha pro čéšku. ` +
                'Text kapitoly se ještě doplňuje.',
            ),
          ],
        },
      };
    },
  },
];

/** Every subchapter shows the femur by name (no "uses the default model" warnings in the editor's Kontrola). */
export const DOCS_CHAPTERS: readonly DocsChapter[] = CHAPTERS.map((chapter) => ({
  ...chapter,
  input: (m, imageId, planned) => ({
    ...chapter.input(m, imageId, planned),
    subchapterModels: chapter.subchapters.map((headingBlockId) => ({ headingBlockId, modelId: m.id })),
  }),
}));

export const DOCS_COURSE = {
  name: 'Kosti dolní končetiny: stehenní kost',
  description:
    'Stavba stehenní kosti od hlavice po kondyly: texty kapitol odkazují na oblasti 3D modelu preparátu, ' +
    'na konci je procvičovací kvíz a zápočtový test.',
} as const;

// ---- Quizzes --------------------------------------------------------------------------------------------------------

const choice = (itemId: string, text: string) => ({ itemId, text });

export type DocsQuizKey = 'practice' | 'test';

export interface DocsQuiz {
  key: DocsQuizKey;
  name: string;
  chapter: DocsChapterKey;
  input: (model: DocsModelRef, chapterId: string) => Record<string, unknown>;
}

/** The texture questions' areas (problem areas of the model, AN-028) and the wrong area a student picks instead. */
export const DOCS_TEXTURE_QUESTIONS = {
  practice: { right: 'caput femoris', wrong: 'collum femoris' },
  test: { right: 'trochanter major', wrong: 'trochanter minor' },
} as const;

export const DOCS_QUIZZES: readonly DocsQuiz[] = [
  {
    key: 'practice',
    name: 'Stehenní kost: procvičení',
    chapter: 'proximal',
    input: (m, chapterId) => ({
      name: 'Stehenní kost: procvičení',
      description:
        'Procvičení názvosloví stehenní kosti: šest otázek všech typů včetně označení oblasti na modelu. Kvíz jde ' +
        'opakovat, po odevzdání uvidíte správné odpovědi.',
      chapterId,
      timeLimit: 20,
      maxAttempts: null,
      showCorrectAnswers: true,
      questions: [
        {
          type: 'SINGLE_CHOICE',
          questionText: 'Která část stehenní kosti se kloubí s jamkou pánevní kosti?',
          points: 1,
          options: [
            choice('a', 'Hlavice (caput femoris)'),
            choice('b', 'Velký chocholík (trochanter major)'),
            choice('c', 'Mediální kondyl (condylus medialis)'),
            choice('d', 'Drsnatina hýžďová (tuberositas glutealis)'),
          ],
          key: { type: 'SINGLE_CHOICE', correctItemId: 'a' },
        },
        {
          type: 'MULTIPLE_CHOICE',
          questionText: 'Které útvary patří k proximálnímu konci stehenní kosti?',
          points: 2,
          options: [
            choice('a', 'trochanter major'),
            choice('b', 'trochanter minor'),
            choice('c', 'linea intertrochanterica'),
            choice('d', 'facies patellaris'),
            choice('e', 'condylus lateralis'),
          ],
          key: { type: 'MULTIPLE_CHOICE', correctItemIds: ['a', 'b', 'c'] },
        },
        {
          type: 'OPEN_TEXT',
          questionText: 'Jak se latinsky jmenuje krček stehenní kosti?',
          points: 1,
          key: { type: 'OPEN_TEXT', acceptableAnswers: ['collum femoris'], exactMatch: false },
        },
        {
          type: 'MATCHING',
          questionText: 'Přiřaďte útvar k části stehenní kosti, na které leží.',
          points: 3,
          leftItems: [choice('l1', 'caput femoris'), choice('l2', 'linea aspera'), choice('l3', 'condylus medialis')],
          rightItems: [choice('r1', 'proximální konec'), choice('r2', 'tělo'), choice('r3', 'distální konec')],
          key: { type: 'MATCHING', correctMatches: { l1: 'r1', l2: 'r2', l3: 'r3' } },
        },
        {
          type: 'ORDERING',
          questionText: 'Seřaďte útvary stehenní kosti od proximálního konce k distálnímu.',
          points: 2,
          items: [
            choice('o1', 'hlavice'),
            choice('o2', 'krček'),
            choice('o3', 'malý chocholík'),
            choice('o4', 'drsná čára'),
            choice('o5', 'kondyly'),
          ],
          key: { type: 'ORDERING', correctOrder: ['o1', 'o2', 'o3', 'o4', 'o5'] },
        },
        {
          type: 'TEXTURE_CLICK',
          questionText: 'Označte na modelu hlavici stehenní kosti.',
          points: 2,
          modelId: m.id,
          textureId: m.textures.parts1.id,
          key: { type: 'TEXTURE_CLICK', areaId: docsAreaId(m, 'parts1', DOCS_TEXTURE_QUESTIONS.practice.right) },
        },
      ],
    }),
  },
  {
    key: 'test',
    name: 'Stehenní kost: zápočtový test',
    chapter: 'body',
    input: (m, chapterId) => ({
      name: 'Stehenní kost: zápočtový test',
      description: 'Zápočtový test: 15 minut a jediný pokus. Správné odpovědi se po odevzdání nezobrazí.',
      chapterId,
      timeLimit: 15,
      maxAttempts: 1,
      showCorrectAnswers: false,
      questions: [
        {
          type: 'SINGLE_CHOICE',
          questionText: 'Na který útvar se upíná velký sval hýžďový?',
          points: 1,
          options: [
            choice('a', 'tuberositas glutealis'),
            choice('b', 'linea pectinea'),
            choice('c', 'fossa trochanterica'),
          ],
          key: { type: 'SINGLE_CHOICE', correctItemId: 'a' },
        },
        {
          type: 'OPEN_TEXT',
          questionText: 'Jak se latinsky jmenuje drsná čára na zadní ploše těla stehenní kosti?',
          points: 1,
          key: { type: 'OPEN_TEXT', acceptableAnswers: ['linea aspera'], exactMatch: false },
        },
        {
          type: 'MULTIPLE_CHOICE',
          questionText: 'Které čáry ohraničují podkolenní plochu (facies poplitea)?',
          points: 2,
          options: [
            choice('a', 'linea supracondylaris medialis'),
            choice('b', 'linea supracondylaris lateralis'),
            choice('c', 'linea intertrochanterica'),
            choice('d', 'linea pectinea'),
          ],
          key: { type: 'MULTIPLE_CHOICE', correctItemIds: ['a', 'b'] },
        },
        {
          type: 'TEXTURE_CLICK',
          questionText: 'Označte na modelu velký chocholík.',
          points: 2,
          modelId: m.id,
          textureId: m.textures.parts1.id,
          key: { type: 'TEXTURE_CLICK', areaId: docsAreaId(m, 'parts1', DOCS_TEXTURE_QUESTIONS.test.right) },
        },
      ],
    }),
  },
];

// ---- What the class did ---------------------------------------------------------------------------------------------

/**
 * One student's part, replayed through the API as that student (T1 reading progress, T2 browser batches, attempts),
 * in the order a student works: read, look at the model, then the quiz. `practice` and `test` list per question
 * whether the answer is right (question order of DOCS_QUIZZES); a wrong answer is a plausible mistake.
 */
export interface DocsStudentPlan {
  login: string;
  /** Subchapters of each published chapter read to the end (0 = only opened, absent = never opened). */
  read: Partial<Record<DocsChapterKey, number>>;
  practice?: readonly boolean[];
  test?: readonly boolean[];
}

const T = true;
const F = false;

/**
 * Twelve students of the group: six read the whole first chapter before the practice quiz and six only opened it
 * (both groups ≥ 5 for "Studium a výsledek", AN-029; 12 first attempts ≥ 10 for "Kvalita otázek", AN-020). Tereza
 * read the first chapter and the first subchapter of the second, did the practice quiz once (4 of 11 points) and not
 * the test yet; the screenshots then take the practice quiz again with her (scripts/docs/screenshots.config.mjs).
 */
export const DOCS_CLASS: readonly DocsStudentPlan[] = [
  { login: 'novakova', read: { proximal: 3, body: 1 }, practice: [T, F, T, F, T, F] },
  { login: 'dvorak', read: { proximal: 3, body: 3 }, practice: [T, T, T, T, T, T], test: [T, T, T, T] },
  { login: 'prochazkova', read: { proximal: 3, body: 3 }, practice: [T, T, T, T, F, T], test: [T, T, F, T] },
  { login: 'vesela', read: { proximal: 3, body: 3 }, practice: [T, F, T, T, T, T], test: [T, F, T, T] },
  { login: 'markova', read: { proximal: 3, body: 2 }, practice: [T, T, F, T, T, F], test: [T, T, T, F] },
  { login: 'nemcova', read: { proximal: 3, body: 0 }, practice: [T, T, T, T, T, F], test: [F, T, T, T] },
  { login: 'cerny', read: { proximal: 0 }, practice: [T, F, F, T, F, F], test: [T, F, F, F] },
  { login: 'horak', read: { proximal: 0 }, practice: [F, T, F, F, T, F], test: [F, F, T, F] },
  { login: 'pokorny', read: { proximal: 0 }, practice: [T, F, T, F, F, F], test: [T, F, F, T] },
  { login: 'krejci', read: { proximal: 0, body: 0 }, practice: [T, T, F, T, F, F], test: [T, T, F, F] },
  { login: 'benesova', read: { proximal: 0 }, practice: [F, F, T, T, T, F], test: [F, T, F, F] },
  { login: 'fiala', read: { proximal: 0 }, practice: [T, F, F, F, T, T] },
];

/**
 * Picks on the "Výběžky a plochy" texture in the model detail (T2 `area-select`, context model): each listed student
 * clicks once into the given area. A cell of the heatmap shows from 5 different students (AN-067), so the first three
 * show and the last (3 students) stays hidden.
 */
export const DOCS_PICKS: readonly { area: string; students: readonly string[] }[] = [
  { area: 'caput femoris', students: ['dvorak', 'prochazkova', 'vesela', 'markova', 'nemcova', 'cerny', 'horak'] },
  { area: 'trochanter major', students: ['novakova', 'dvorak', 'pokorny', 'krejci', 'benesova', 'fiala'] },
  { area: 'condylus medialis', students: ['prochazkova', 'vesela', 'markova', 'cerny', 'krejci'] },
  { area: 'facies patellaris', students: ['horak', 'fiala', 'benesova'] },
];

/** How many days back each student's learning records are moved (the heatmap counts only days before today). */
export const DOCS_BACKDATE_DAYS = { min: 2, max: 9 } as const;

/**
 * The area names the dataset refers to, by texture: what the chapters and quizzes link (recorded by building them
 * against a model whose area lookup notes every name), the picks and the replay's wrong texture answers. Nothing keeps a list of the CSVs' names: the
 * seed checks these against the CSVs it loads from MISH_DOCS_ASSETS (`missingAreaNames`).
 */
export function referencedAreaNames(): Record<PartsKey, string[]> {
  const used: Record<PartsKey, Set<string>> = { parts1: new Set(), parts2: new Set() };
  const recording = (key: PartsKey) =>
    new Proxy({} as Record<string, string>, {
      get: (_, name) => {
        if (typeof name !== 'string') return undefined;
        used[key].add(name);
        return `area-${name}`;
      },
    });
  const model: DocsModelRef = {
    id: 'model',
    textures: {
      parts1: { id: 'parts1', areaIds: recording('parts1') },
      parts2: { id: 'parts2', areaIds: recording('parts2') },
    },
  };
  for (const chapter of DOCS_CHAPTERS) chapter.input(model, 'image', 'planned');
  for (const quiz of DOCS_QUIZZES) quiz.input(model, 'chapter');
  for (const pick of DOCS_PICKS) used.parts1.add(pick.area);
  // The replay answers texture questions by the right area or a plausible wrong one.
  for (const q of Object.values(DOCS_TEXTURE_QUESTIONS)) used.parts1.add(q.right).add(q.wrong);
  return { parts1: [...used.parts1], parts2: [...used.parts2] };
}
