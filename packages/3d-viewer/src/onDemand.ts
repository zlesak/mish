// What an ordinary scene never uses, loaded when first asked for: the stage of the landing page (with its controls), the
// OBJ parser (the server serves converted GLB, R28) and the picture of a model. One chunk for all: every chunk is one
// more line in each remoteEntry.js, which has its own budget.
export { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
export { StageViewer } from './react/StageViewer';
export { scenePose, takeModelPicture } from './scene/modelPicture';
