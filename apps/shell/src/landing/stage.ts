/**
 * The model of the landing page's stage (#295, #611). A visitor cannot read models from the API, so the stage shows files
 * that ship with the release. Without the scan's setting (scan.ts) that is the stand-in here: the seed's generated torus
 * "Anuloid (ukázka)" (`node scripts/seed/make-landing-stage.ts` regenerates its files).
 */
import type { StageArea, StageShot } from '@mish/3d-viewer';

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
  /** The scan of the femur with its areas, or the stand-in. */
  readonly scan: boolean;
  readonly model: { readonly url: string; readonly textureUrl: string };
  readonly areas?: { readonly textureUrl: string; readonly list: StageArea[] } | undefined;
  readonly posters?: { readonly wide: Poster; readonly narrow: Poster } | undefined;
  readonly views?: ScanViews | undefined;
}

/** Sizes of the posters; the stylesheet has the same proportions (StageView.module.css). */
export const POSTER_SIZES = { wide: { width: 1440, height: 836 }, narrow: { width: 390, height: 360 } } as const;

export const STAND_IN_LABELS: readonly {
  id: 'outer' | 'top' | 'inner';
  point: Vec3;
  normal: Vec3;
  side: 'left' | 'right';
}[] = [
  { id: 'outer', point: [0.108, 0, 0.994], normal: [0.108, 0, 0.994], side: 'right' },
  { id: 'top', point: [-0.65, 0.3, -0.26], normal: [0, 1, 0], side: 'left' },
  { id: 'inner', point: [0.149, 0, -0.371], normal: [-0.3725, 0, 0.9275], side: 'right' },
];

export const standIn: StageSource = {
  scan: false,
  model: { url: '/landing/stage/anuloid.obj', textureUrl: '/landing/stage/anuloid.png' },
  posters: {
    wide: {
      src: '/landing/stage/poster.webp',
      ...POSTER_SIZES.wide,
      labels: [
        { id: 'outer', x: 76.46, y: 67.36 },
        { id: 'top', x: 62.42, y: 32.89 },
        { id: 'inner', x: 76.49, y: 38.88 },
      ],
    },
    narrow: {
      src: '/landing/stage/poster-narrow.webp',
      ...POSTER_SIZES.narrow,
      labels: [
        { id: 'outer', x: 53.91, y: 72.36 },
        { id: 'top', x: 31.59, y: 37.89 },
        { id: 'inner', x: 53.96, y: 43.88 },
      ],
    },
  },
};

/** Every file the stand-in refers to (they are in apps/shell/public). */
export const stageFiles = (stage: StageSource): string[] => [
  stage.model.url,
  stage.model.textureUrl,
  ...(stage.posters ? [stage.posters.wide.src, stage.posters.narrow.src] : []),
];
