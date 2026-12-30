// The code of the model of a question (./TextureScene.tsx), and whether it failed to arrive: the player and the result
// take away what speaks of the model then (useViewerFailed).

import { importTextureScene } from './sceneImport';

/** `missing`: the last load failed and none has succeeded since. */
export const textureSceneCode = { missing: false };

export const loadTextureScene = () =>
  importTextureScene().then(
    (module) => {
      textureSceneCode.missing = false;
      return module;
    },
    (error: unknown) => {
      textureSceneCode.missing = true;
      throw error;
    },
  );
