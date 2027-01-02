// Public API of the `models` module (AR-03). Other modules import only from here.
export { ModelsModule } from './models.module';
export { ModelAreaNames } from './area-names';
export { ModelOwnerSource } from './owner-source';
export { PublicModels, type PublicFile, type PublicModel, type PublicTexture } from './public-models';
export { ModelsPublicApi, type ModelAreas, type ModelForQuiz, type PublishedModelRef } from './public-api';
export {
  AttemptSnapshotFiles,
  ModelChapterAreaLinks,
  ModelQuizQuestions,
  type ChapterAreaLinkLoss,
  type ModelQuizUse,
  type ModelTextureQuestion,
  type SnapshotTransaction,
} from './ports';
/**
 * JSON body limit of createModel / updateModel, sized for the worst case of MOD-017 (DEVCR-M2-4 MINOR-1): a
 * `description` of 250 000 characters that are each 3 bytes in UTF-8 (750 000 bytes; JSON keeps them unescaped) plus
 * the name, the student description and the file tree, with room to spare: 800 KiB. nginx allows 1 MiB on this path.
 */
export const MODELS_JSON_BODY_LIMIT = '800kb';
export { ModelUseSource } from './use-source';
