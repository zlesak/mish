import type { useTranslation } from '@mish/i18n';
import { hexColorMatch } from '../scene/textureMask';

type Translate = ReturnType<typeof useTranslation<'viewer'>>['t'];

/** A named part of a texture identified by its colour in that texture (glossary: oblast / area). */
export interface ViewerArea {
  /** The other texture (mask) that carries the area colours. */
  textureId: string;
  /** `#rrggbb` */
  color: string;
  /**
   * Name shown in the area list and announced when selected (from the area annotation CSV). Optional: a quiz has no
   * name to give (`QuizArea`).
   */
  label?: string;
  /** Name of the area's texture: the list adds it where two textures have an area of the same name. */
  textureName?: string;
  /**
   * Letter of the area in a quiz attempt (R50). In the quiz mode this is the only text of the area the viewer shows.
   */
  letter?: string;
  /** Only a `QuizArea` has it: a quiz area cannot be passed to the explore mode, so a quiz cannot forget `mode`. */
  quizArea?: never;
}

/** An area as a quiz has it (R50): the colour that selects it and its letter, and no place for a name. */
export type QuizArea = Pick<ViewerArea, 'textureId' | 'color'> & {
  letter: string;
  quizArea: true;
  label?: never;
  textureName?: never;
};

/** How areas are named for people: by their names, or only by letters (the quiz mode, #41). */
export type AreaLabels = 'names' | 'letters';

/** The text of an area for the given mode; `''` for an area without a letter in letters mode (it is not shown). */
export const areaText = (area: ViewerArea, mode: AreaLabels): string =>
  mode === 'letters' ? (area.letter ?? '') : (area.label ?? '');

/**
 * An area's name in the list and the announcement, with its texture where another of the `offered` textures has an area
 * of the same name. A quiz has neither a list nor names (its row says the letter).
 */
export function areaName(area: ViewerArea, offered: readonly ViewerArea[], t: Translate): string {
  const text = area.label ?? '';
  const repeated = offered.some((other) => other.textureId !== area.textureId && other.label === text);
  return repeated && area.textureName ? t('viewer:areas.inTexture', { name: text, texture: area.textureName }) : text;
}

/** Areas as the viewer shows them: in letters mode only those that have a letter. */
export const visibleAreas = (areas: readonly ViewerArea[], mode: AreaLabels): readonly ViewerArea[] =>
  mode === 'letters' ? areas.filter((area) => !!area.letter) : areas;

/**
 * The areas the combobox offers (#243): those of the shown texture when the host switches textures (`null` = main
 * texture, which normally has none), every area when it does not (`undefined`, a chapter).
 */
export const offeredAreas = (
  areas: readonly ViewerArea[],
  activeTextureId: string | null | undefined,
): readonly ViewerArea[] =>
  activeTextureId === undefined ? areas : areas.filter((area) => area.textureId === activeTextureId);

/**
 * The shown texture as far as offering areas goes: the own look of a model without a main texture (a GLB with its
 * texture inside, #617) offers every area, as each can be drawn on its areas texture.
 */
export const offeringTexture = (
  model: { mainTextureUrl?: string | null } | undefined,
  activeTextureId: string | null | undefined,
): string | null | undefined =>
  activeTextureId === null && model && !model.mainTextureUrl ? undefined : activeTextureId;

/**
 * The area a picked colour belongs to: same texture, colour within the mask tolerance (painted masks have noisy
 * edges, the worker uses the same tolerance).
 */
export function findArea(
  areas: readonly ViewerArea[],
  textureId: string | null,
  color: string,
): ViewerArea | undefined {
  return areas.find((area) => area.textureId === textureId && hexColorMatch(color, area.color));
}

/** Identity of an area on the scene (#286): its texture and colour, the same colour in any letter case. */
export const areaKey = (area: Pick<ViewerArea, 'textureId' | 'color'>): string =>
  `${area.textureId}|${area.color.toLowerCase()}`;

/**
 * The areas that get a callout (#286): the offered ones that have a name. A name is the callout's text; letters mode
 * never has callouts (the caller does not ask), and an unnamed area has nothing to show.
 */
export const calloutAreas = (
  areas: readonly ViewerArea[],
  activeTextureId: string | null | undefined,
): readonly ViewerArea[] => offeredAreas(areas, activeTextureId).filter((area) => !!area.label?.trim());
