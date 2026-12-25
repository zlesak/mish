// Public API of @mish/3d-viewer (MF singleton together with `three`, MF-01). #20, R16.
export { isModelUnavailable, ModelViewer, type ModelViewerHandle, type ModelViewerProps } from './react/ModelViewer';
export {
  defaultFileUrl,
  fromModelDetail,
  type FromModelDetailOptions,
  type ModelDetailInput,
  type ModelDetailTexture,
  type ViewerModelInput,
} from './adapter/modelDetail';
export { fromQuizModel, type AttemptLetter, type AttemptModelInput, type QuizTextureInput } from './adapter/quizModel';
export { parseAreasCsv, type AreaCsvRow } from './adapter/areasCsv';
export type { ViewOrientation } from './react/cubeGeometry';
export { isWebGL2Available } from './react/webgl';
export type { AreaLabels, ViewerArea } from './react/areas';
export type { TextureChoice } from './react/TextureList';
export {
  ViewerController,
  type OperationContext,
  type ViewerDebugState,
  type ViewerModel,
  type ViewerSelection,
  type ViewerTexture,
} from './scene/ViewerController';
export { AREA_HIGHLIGHTED_MARK, MODEL_RENDERED_MARK } from './scene/ThreeJSScene';
export type {
  AreaPick,
  BackgroundSpec,
  HighlightBase,
  LoadPhase,
  PictureError,
  PictureOptions,
  PictureResult,
  PictureView,
  SceneCallbacks,
} from './scene/types';
// The landing page's stage (#295): a bare, self-rotating model without the viewer's controls.
export { StageViewer } from './react/LazyStageViewer';
export type { StageArea, StageViewerAnchor, StageViewerProps } from './react/StageViewer';
export type { StageAnchor, StageControl, StageProjection } from './scene/StageControl';
export type { StageShot } from './scene/stagePose';
