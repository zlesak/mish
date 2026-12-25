// What an ordinary scene never uses, loaded when first asked for: the stage of the landing page (with its controls) and
// the OBJ parser (the server serves converted GLB, R28). One chunk for both: every chunk is one more line in each
// remoteEntry.js, which has its own budget.
export { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
export { StageViewer } from './react/StageViewer';
