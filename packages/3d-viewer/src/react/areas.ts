import { colorMatch } from '../scene/textureMask';

/** A named part of a texture identified by its colour in that texture (glossary: oblast / area). */
export interface ViewerArea {
  /** The other texture (mask) that carries the area colours. */
  textureId: string;
  /** `#rrggbb` */
  color: string;
  /** Name shown in the area list and announced when selected (from the area annotation CSV). */
  label: string;
}

const rgb = (hex: string) => {
  const n = Number.parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const;
};

/**
 * The area a picked colour belongs to: same texture, colour within the mask tolerance (painted masks have noisy
 * edges, the worker uses the same tolerance).
 */
export function findArea(
  areas: readonly ViewerArea[],
  textureId: string | null,
  color: string,
): ViewerArea | undefined {
  const [r, g, b] = rgb(color);
  return areas.find((area) => {
    if (area.textureId !== textureId) return false;
    const [ar, ag, ab] = rgb(area.color);
    return colorMatch(r, g, b, ar, ag, ab);
  });
}
