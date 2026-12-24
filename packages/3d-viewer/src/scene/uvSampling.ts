/** Where in a texture a point of the surface is sampled, as the model's material samples it. */

/** How the area texture is sampled, as the model's material samples it (Model.alignTextureToModelMaterial). */
export interface UvSampling {
  /** `true` (three's default, OBJ): image row = (1 − v) · height; `false` (glTF): row = v · height. */
  flipY: boolean;
  /** Repeat wrapping in u / v; otherwise UVs are clamped to the edge. */
  wrapU: boolean;
  wrapV: boolean;
  /** Mirrored repeat: every other repetition runs backwards (`wrapU`/`wrapV` are true then). */
  mirrorU?: boolean;
  mirrorV?: boolean;
  /** The texture's transform (`Texture.matrix`, column-major 3 × 3); absent: none. */
  matrix?: number[];
}

const wrapped = (t: number, repeat: boolean, mirror?: boolean) => {
  if (t >= 0 && t <= 1 && (!repeat || t < 1)) return t;
  if (mirror) return 1 - Math.abs(t - 2 * Math.floor(t / 2) - 1);
  return repeat ? t - Math.floor(t) : Math.min(1, Math.max(0, t));
};

/**
 * Where in the texture the material samples the surface point (u, v): both 0–1, `v` not yet flipped (see `flipY`).
 * `null` for a coordinate that is not a number.
 */
export function textureSpot(sampling: UvSampling, u: number, v: number): [u: number, v: number] | null {
  const m = sampling.matrix;
  const tu = m ? m[0]! * u + m[3]! * v + m[6]! : u;
  const tv = m ? m[1]! * u + m[4]! * v + m[7]! : v;
  if (!Number.isFinite(tu) || !Number.isFinite(tv)) return null;
  return [wrapped(tu, sampling.wrapU, sampling.mirrorU), wrapped(tv, sampling.wrapV, sampling.mirrorV)];
}

/** Index of the mask pixel at (u, v) as the material samples it, or `-1` for a coordinate that is not a number. */
export function maskPixel(width: number, height: number, sampling: UvSampling, u: number, v: number): number {
  const spot = textureSpot(sampling, u, v);
  if (!spot) return -1;
  const [uu, vv] = spot;
  const x = Math.min(width - 1, Math.floor(uu * width));
  const row = sampling.flipY ? (1 - vv) * height : vv * height;
  const y = Math.min(height - 1, Math.max(0, Math.floor(row)));
  return y * width + x;
}
