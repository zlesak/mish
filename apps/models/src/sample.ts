// The sample model until the models API (#23): the 3D viewer's test fixture (33 kB), emitted by the build as a hashed
// asset of this remote (/remotes/models/static/...), so it is part of the one release like any other file.
import sampleModel from '../../../packages/3d-viewer/fixtures/sample_model.glb';

export { SAMPLE_MODEL_ID } from './routes';
export const sampleModelUrl: string = sampleModel;
