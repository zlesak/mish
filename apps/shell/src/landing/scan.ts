/**
 * The scan of the femur is not in the repository (the permission to publish it is open). A build with `MISH_LANDING_SCAN`
 * set to the folder with the prepared files takes their manifest (`scan.json`) in as a constant, and the server of the
 * release serves the folder at `/landing/scan/` (scan-setting.ts, tools/mf-config/src/serve.ts). Without it: the stand-in.
 */
import { NEUTRAL_VIEWS, standIn, type Poster, type ScanViews, type StageSource, type Vec3 } from './stage';

export interface ScanManifest {
  readonly model: string;
  readonly texture: string;
  readonly areasTexture: string;
  readonly areas: readonly {
    readonly name: string;
    readonly color: string;
    /** Places for the label: `[point, normal]`, the overall one first. */
    readonly spots?: readonly (readonly [Vec3, Vec3])[] | undefined;
  }[];
  readonly posters?: { readonly wide: Poster; readonly narrow: Poster };
  /** Where the camera looks; what is missing is neutral. */
  readonly views?: Partial<ScanViews>;
}

declare const __MISH_LANDING_SCAN__: ScanManifest | null | undefined;

export const SCAN_PATH = '/landing/scan/';

export function stageSourceFor(manifest: ScanManifest | null): StageSource {
  if (!manifest) return standIn;
  const file = (name: string) => `${SCAN_PATH}${name}`;
  const { posters } = manifest;
  return {
    scan: true,
    views: { ...NEUTRAL_VIEWS, ...manifest.views },
    model: { url: file(manifest.model), textureUrl: file(manifest.texture) },
    areas: {
      textureUrl: file(manifest.areasTexture),
      list: manifest.areas.map(({ name, color, spots }) => ({
        key: name,
        color,
        ...(spots && { spots: spots.map(([point, normal]) => ({ point, normal })) }),
      })),
    },
    posters: posters && {
      wide: { ...posters.wide, src: file(posters.wide.src) },
      narrow: { ...posters.narrow, src: file(posters.narrow.src) },
    },
  };
}

export const stageSource = stageSourceFor(typeof __MISH_LANDING_SCAN__ === 'undefined' ? null : __MISH_LANDING_SCAN__);
