/**
 * The model of the landing page's stage (#295, #611, #853). A visitor cannot read models from the API, so the stage
 * shows files that ship with the release: without the scan's setting (scan.ts) a schematic right femur generated from
 * geometry (`node scripts/seed/make-landing-stage.ts` writes its files and femur.json).
 */
import type { StageArea, StageShot } from '@mish/3d-viewer';
import femur from './femur.json';

export type Vec3 = readonly [number, number, number];

export type StageLayout = 'wide' | 'narrow';

/**
 * Where the camera looks on the scan. These are measured on the scan, so they come with it (scan.json `views`); the
 * values here are neutral.
 */
export interface ScanViews {
  /** The first shot of each layout: what its poster is a picture of. */
  readonly intro: Readonly<Record<StageLayout, StageShot>>;
  /** The whole model in the list of structures, and after the quiz: direction towards the camera, turn of the picture. */
  readonly list: Vec3;
  readonly done: Vec3;
  readonly wholeRoll: Readonly<Record<StageLayout, number>>;
  readonly areaRoll: Readonly<Record<StageLayout, number>>;
  /** By area name, where the area's own normal or the usual distance does not do. */
  readonly areas: Readonly<Record<string, { readonly direction?: Vec3; readonly size?: number }>>;
  /** How close the camera comes to an area of the list or the chapter, and in the quiz (1 = the whole model fits). */
  readonly areaSize: number;
  readonly quizSize: number;
  /** By the asked area: where the quiz looks from, and how high on the model (0 = bottom, 1 = top). */
  readonly questions: Readonly<Record<string, { readonly direction: Vec3; readonly height: number }>>;
}

const FRONT: Vec3 = [0, 0, 1];
export const NEUTRAL_VIEWS: ScanViews = {
  intro: {
    wide: { direction: FRONT, size: 1, center: [0.74, 0.5] },
    narrow: { direction: FRONT, size: 0.95 },
  },
  list: FRONT,
  done: FRONT,
  wholeRoll: { wide: 0, narrow: 0 },
  areaRoll: { wide: 0, narrow: 0 },
  areas: {},
  areaSize: 1,
  quizSize: 1,
  questions: {},
};

/** A picture of the model as the stage first shows it, one per layout, with the places of its labels in percent. */
export interface Poster {
  readonly src: string;
  readonly width: number;
  readonly height: number;
  readonly labels: readonly { readonly id: string; readonly x: number; readonly y: number }[];
}

export interface StageSource {
  /** A scan of a real specimen; otherwise the schematic model, and the page says so. */
  readonly scan: boolean;
  readonly model: { readonly url: string; readonly textureUrl: string };
  readonly areas: { readonly textureUrl: string; readonly list: StageArea[] };
  readonly posters?: { readonly wide: Poster; readonly narrow: Poster } | undefined;
  readonly views?: ScanViews | undefined;
}

/** A structure of a manifest as an area of the viewer. */
export function stageArea({
  name,
  color,
  spots,
}: {
  name: string;
  color: string;
  spots?: readonly (readonly (readonly number[])[])[] | undefined;
}): StageArea {
  return {
    key: name,
    color,
    ...(spots && { spots: spots.map(([point, normal]) => ({ point: point as Vec3, normal: normal as Vec3 })) }),
  };
}

/** Sizes of the posters; the stylesheet has the same proportions (StageView.module.css). */
export const POSTER_SIZES = { wide: { width: 1440, height: 836 }, narrow: { width: 390, height: 360 } } as const;

/** Where the camera looks on the schematic femur: +x is medial, +z the front. */
const FEMUR_VIEWS: ScanViews = {
  intro: {
    wide: { direction: [0.22, 0.08, 0.97], size: 0.8, center: [0.72, 0.54] },
    narrow: { direction: [0.22, 0.08, 0.97], size: 0.82, center: [0.5, 0.54] },
  },
  list: [0.25, 0.08, 0.96],
  done: [0.25, 0.08, 0.96],
  wholeRoll: { wide: 0, narrow: 0 },
  areaRoll: { wide: 0, narrow: 0 },
  areas: {
    'caput femoris': { direction: [0.45, 0.2, 0.87] },
    'fossa trochanterica': { direction: [0.45, 0.5, -0.74] },
    'trochanter minor': { direction: [0.6, 0, -0.8] },
    'fossa intercondylaris': { direction: [0, -0.45, -0.89] },
    'facies poplitea': { direction: [0, 0, -1] },
    'corpus femoris': { direction: [0.22, 0.08, 0.97], size: 1.2 },
  },
  areaSize: 2.2,
  quizSize: 2.2,
  questions: {
    'trochanter minor': { direction: [0.45, 0.1, -0.89], height: 0.8 },
    'condylus medialis': { direction: [0.15, -0.2, -0.97], height: 0.13 },
    'facies patellaris': { direction: FRONT, height: 0.12 },
  },
};

/** The schematic femur: what a release without the scan shows. */
export const schematic: StageSource = {
  scan: false,
  model: { url: `/landing/stage/${femur.model}`, textureUrl: `/landing/stage/${femur.texture}` },
  areas: { textureUrl: `/landing/stage/${femur.areasTexture}`, list: femur.areas.map(stageArea) },
  views: FEMUR_VIEWS,
  posters: {
    wide: {
      src: '/landing/stage/poster.webp',
      ...POSTER_SIZES.wide,
      labels: [
        { id: 'caput femoris', x: 74.12, y: 13.47 },
        { id: 'trochanter major', x: 68.97, y: 19.34 },
        { id: 'linea intertrochanterica', x: 67.96, y: 25.49 },
      ],
    },
    narrow: {
      src: '/landing/stage/poster-narrow.webp',
      ...POSTER_SIZES.narrow,
      labels: [
        { id: 'caput femoris', x: 53.47, y: 12.37 },
        { id: 'trochanter major', x: 45.06, y: 18.46 },
      ],
    },
  },
};

/** Every file a stage refers to (they are in apps/shell/public). */
export const stageFiles = (stage: StageSource): string[] => [
  stage.model.url,
  stage.model.textureUrl,
  stage.areas.textureUrl,
  ...(stage.posters ? [stage.posters.wide.src, stage.posters.narrow.src] : []),
];
