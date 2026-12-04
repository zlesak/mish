/**
 * The model of the landing page's stage (#295). A visitor cannot read models from the API, so the stage shows a file that
 * ships with the release (apps/shell/public/landing/stage/), like the videos (videos.ts): the model is shown only when
 * this registry names it, and stage.test.ts checks that every file exists. Until it names one, the landing page keeps
 * the drawing (ModelPreview). The placeholder is the seed's generated torus "Anuloid (ukázka)"
 * (`node scripts/seed/make-landing-stage.ts` regenerates its files); the product owner replaces it with a real scan by
 * swapping the files and the label points here.
 */
export type Vec3 = readonly [number, number, number];

/** A label of a region: a point on the model's surface with its normal, and where the poster has it. */
export interface StageLabel {
  /** Which name it has in the `shell` catalog (`landing.stage.<id>`, HeroStage.tsx). */
  readonly id: 'outer' | 'top' | 'inner';
  /** Model space. */
  readonly point: Vec3;
  /** Outward surface normal at `point`: the label hides while the point faces away. */
  readonly normal: Vec3;
  /** Which way the callout goes from the point. */
  readonly side: 'left' | 'right';
  readonly lift: 'up' | 'down';
  /** The point on the poster, in the poster's coordinates ({@link POSTER_SIZE}). */
  readonly poster: { readonly x: number; readonly y: number };
}

export interface HeroStageModel {
  /** Files under apps/shell/public, absolute from the site root. */
  readonly model: `/${string}`;
  readonly texture: `/${string}`;
  /** Picture of the model as the viewer first shows it (same camera), {@link POSTER_SIZE} in proportion. */
  readonly poster?: `/${string}`;
  /** Camera height above the horizon and distance relative to the fitted one (the stage is a demo, so it is fixed). */
  readonly view: { readonly tiltDegrees: number; readonly distanceScale: number };
  readonly secondsPerTurn: number;
  readonly labels: readonly StageLabel[];
}

/** Coordinate space of the poster and its labels; also the proportion (16:10) of the stage's box. */
export const POSTER_SIZE = { width: 640, height: 400 } as const;

export const heroStage: HeroStageModel | undefined = {
  model: '/landing/stage/anuloid.obj',
  texture: '/landing/stage/anuloid.png',
  poster: '/landing/stage/poster.webp',
  view: { tiltDegrees: 35, distanceScale: 0.62 },
  secondsPerTurn: 40,
  // The torus (radii 0.7 and 0.3 around y, as in scripts/seed/synthetic.ts); the area names are the seed's three areas.
  labels: [
    {
      id: 'outer',
      point: [0.108, 0, 0.994],
      normal: [0.108, 0, 0.994],
      side: 'right',
      lift: 'up',
      poster: { x: 457, y: 301 },
    },
    { id: 'top', point: [-0.65, 0.3, -0.26], normal: [0, 1, 0], side: 'left', lift: 'up', poster: { x: 189, y: 167 } },
    {
      id: 'inner',
      point: [0.149, 0, -0.371],
      normal: [-0.3725, 0, 0.9275],
      side: 'right',
      lift: 'up',
      poster: { x: 309, y: 165 },
    },
  ],
};

/** Every file the stage refers to. */
export const stageFiles = (stage: HeroStageModel | undefined): string[] =>
  stage ? [stage.model, stage.texture, ...(stage.poster ? [stage.poster] : [])] : [];
