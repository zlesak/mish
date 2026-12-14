// Test helpers for areas with stable ids (ADR 0009 R88): the server mints random ids; tests derive them from the
// colour so expectations stay readable. Never part of the build (tsconfig.build.json excludes *.fixture.ts).
/** Structurally `ModelArea` / `ModelAreas` of the models public API (shared code imports no module). */
interface ModelArea {
  areaId: string;
  color: string;
  name: string;
}
type ModelAreas = Record<string, ModelArea[]>;

/** The id the fixtures give an area of this colour. */
export const areaIdOf = (color: string): string => `area-${color.replace('#', '').toLowerCase()}`;

/** Areas of one texture from colours: id from the colour, name `Oblast <colour>`. */
export const areasFrom = (...colors: string[]): ModelArea[] =>
  colors.map((color) => ({
    areaId: areaIdOf(color),
    color: color.toLowerCase(),
    name: `Oblast ${color.toLowerCase()}`,
  }));

/** ModelAreas (texture id → areas) from texture id → colours. */
export const modelAreas = (byTexture: Readonly<Record<string, readonly string[]>>): ModelAreas =>
  Object.fromEntries(Object.entries(byTexture).map(([t, colors]) => [t, areasFrom(...colors)]));
