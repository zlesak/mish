import { describe, expect, it } from 'vitest';
import { fromQuizModel, type AttemptModelInput } from './quizModel';

// M3-6: `AttemptModel` + `letters` of a texture question (docs/api/assessment.yaml, R43, R50) → ModelViewer input.

const attemptModel: AttemptModelInput = {
  modelId: 'm1',
  version: 4,
  fileId: 'f-model',
  textures: [
    { textureId: 't-main', textureFileId: 'f-main', isPrimary: true },
    { textureId: 't-areas', textureFileId: 'f-areas', isPrimary: false },
    { textureId: 't-areas', textureFileId: 'f-areas', isPrimary: false },
  ],
};
const question = {
  textureId: 't-areas',
  letters: [
    { letter: 'A', color: '#ff0000' },
    { letter: 'B', color: '#00ff00' },
  ],
};

describe('fromQuizModel', () => {
  it('maps files and textures to URLs (R43), the primary texture to the main texture', () => {
    const input = fromQuizModel(attemptModel, question);
    expect(input?.model).toEqual({
      id: 'm1',
      url: '/api/models/m1/files/f-model',
      version: 4,
      mainTextureUrl: '/api/models/m1/files/f-main',
      textures: [{ id: 't-areas', url: '/api/models/m1/files/f-areas' }],
    });
  });

  it('areas carry only the letter – no `label` at all, there is no name – and keep the server order', () => {
    const input = fromQuizModel(attemptModel, question);
    expect(input?.areas).toEqual([
      { textureId: 't-areas', color: '#ff0000', letter: 'A' },
      { textureId: 't-areas', color: '#00ff00', letter: 'B' },
    ]);
    expect(input?.areas.some((a) => 'label' in a)).toBe(false);
    expect(input?.name).toBeNull();
  });

  it('uses the given file URL builder and puts no token in the URL', () => {
    const input = fromQuizModel(attemptModel, question, { fileUrl: (m, f) => `/x/${m}/${f}` });
    expect(input?.model.url).toBe('/x/m1/f-model');
    expect(JSON.stringify(input)).not.toMatch(/token|access/i);
  });

  it('a snapshot without a model file cannot be shown', () => {
    expect(fromQuizModel({ ...attemptModel, fileId: '' }, question)).toBeNull();
    expect(fromQuizModel(null, question)).toBeNull();
  });

  it('a snapshot without a primary texture has no main texture', () => {
    const input = fromQuizModel({ ...attemptModel, textures: [attemptModel.textures[1]!] }, question);
    expect(input?.model.mainTextureUrl).toBeNull();
  });
});
