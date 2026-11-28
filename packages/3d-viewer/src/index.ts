// Public API of @mish/3d-viewer (MF singleton together with `three`, MF-01). #20, R16.
export { ModelViewer, type ModelViewerProps } from './react/ModelViewer';
export { isWebGL2Available } from './react/webgl';
export type { ViewerArea } from './react/areas';
export {
  ViewerController,
  type ViewerDebugState,
  type ViewerModel,
  type ViewerSelection,
  type ViewerTexture,
} from './scene/ViewerController';
export { MODEL_RENDERED_MARK } from './scene/ThreeJSScene';
export type { AreaPick, BackgroundSpec, LoadPhase, SceneCallbacks } from './scene/types';
