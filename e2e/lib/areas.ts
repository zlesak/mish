// Areas of a model as getModel serves them (`Texture.areas`, ADR 0009 R88): a texture question's key and a chapter's
// area link name an area by its stable id, which only the processed model knows, so the suite reads it from there.

export interface ServedArea {
  areaId: string;
  color: string;
  name: string;
}

/** The fields of a texture (getModel `Texture`) these helpers read. */
export interface TextureWithAreas {
  id?: string;
  name?: string | null;
  areas?: readonly ServedArea[] | null;
}

/** The stable id of the texture's area of `color` (case-insensitive); a colour it does not have is a suite bug. */
export function areaIdIn(texture: TextureWithAreas | undefined, color: string): string {
  const id = texture?.areas?.find((a) => a.color.toLowerCase() === color.toLowerCase())?.areaId;
  if (!id) throw new Error(`texture ${texture?.id ?? '?'} has no area ${color}`);
  return id;
}
