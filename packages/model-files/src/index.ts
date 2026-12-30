// Public API of @mish/model-files: pure functions shared by the upload form (M2-7) and the models module (M2-4).
export * from './types.js';
export { classifyText, decodeText, detectFileType, SNIFF_BYTES, TYPES_FOR_ROLE, type Detection } from './classify.js';
export { inspectObj, ObjInspector } from './obj.js';
export {
  jpegBroken,
  JpegInspector,
  PngInspector,
  PNG_MAX_CHUNKS,
  PNG_MAX_RAW_BYTES,
  rawLength,
  type PngResult,
} from './picture.js';
export { baseName, extensionOf, MAX_NAME_LENGTH, safeFileName } from './names.js';
export {
  duplicateAreaColors,
  MAX_DUPLICATE_LISTED,
  MAX_DUPLICATE_NAME_LENGTH,
  parseAreasCsv,
  type Area,
  type CsvLineError,
  type DuplicateColor,
  type DuplicateColors,
  type ParsedCsv,
} from './csv.js';
export {
  checkFileTree,
  checkMainTexture,
  checkReplacements,
  replacedFiles,
  uploadIdsOf,
  type UploadFacts,
} from './tree.js';
export { assembleFileTree, type Assembly, type CheckedFile, type UnplacedReason } from './assemble.js';
export {
  allTextures,
  areaOptions,
  areasOf,
  csvAreas,
  draftTextures,
  type AreaOption,
  type DerivedTexture,
  type DerivedTextures,
  type TextureArea,
  type TextureDraft,
  type TextureDrafts,
} from './textures.js';
export {
  matchAreas,
  matchTextures,
  normalizeName,
  relinkTextures,
  type AreaChange,
  type AreaMapping,
  type RelinkOptions,
  type RelinkReport,
  type RelinkResult,
} from './match.js';
export {
  encodeModelDescription,
  MAX_DESCRIPTION_LENGTH,
  parseModelDescription,
  validBackground,
  type ModelBackground,
  type ModelDescription,
} from './description.js';
export { modelsForSelect } from './select.js';
export { FILE_ID, fileRefFromUrl, isFileId, modelFileUrl } from './urls.js';
export {
  AREA_ALPHA_THRESHOLD,
  AREA_COLOR_TOLERANCE,
  channelDistance,
  checkAreaColors,
  JPEG_HALO,
  MAX_COLOR_CHECK_SIDE,
  MAX_COLOR_FINDINGS,
  PRESENT_MIN_SHARE,
  similarAreaColors,
  UNNAMED_MIN_SHARE,
  type RgbaImage,
} from './colors.js';
export {
  GLB_JSON_START,
  glbHasNothingToDraw,
  glbJsonLength,
  MAX_GLB_JSON_BYTES,
  parseGlbJson,
  REFUSED_GLB_EXTENSIONS,
  refusedGlbCompression,
  type RefusedGlbCompression,
} from './glb.js';
