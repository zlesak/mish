import { describe, expect, it } from 'vitest';
import { fromQuizModel, type AttemptModelInput } from '../../src/adapter/quizModel';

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
  it("#251: maps files to URLs (R43); the question's texture is the only one – shown from the first frame", () => {
    const input = fromQuizModel(attemptModel, question);
    // As the old app: a texture question loads only its own texture (the one the areas belong to). It is the model's
    // main texture, so the first frame already shows it (no switch from the primary texture, no flicker), and its
    // other texture, so highlights and clicks read the area colours from it. The primary texture is not downloaded.
    expect(input?.model).toEqual({
      id: 'm1',
      url: '/api/models/m1/files/f-model',
      version: 4,
      mainTextureUrl: '/api/models/m1/files/f-areas',
      textures: [{ id: 't-areas', url: '/api/models/m1/files/f-areas' }],
    });
    expect(JSON.stringify(input)).not.toContain('f-main');
  });

  it('a question on the primary texture itself works the same way', () => {
    const input = fromQuizModel(attemptModel, { ...question, textureId: 't-main' });
    expect(input?.model.mainTextureUrl).toBe('/api/models/m1/files/f-main');
    expect(input?.model.textures).toEqual([{ id: 't-main', url: '/api/models/m1/files/f-main' }]);
  });

  it('areas carry only the letter – no `label` at all, there is no name – and keep the server order', () => {
    const input = fromQuizModel(attemptModel, question);
    expect(input?.areas).toEqual([
      { textureId: 't-areas', color: '#ff0000', letter: 'A', quizArea: true },
      { textureId: 't-areas', color: '#00ff00', letter: 'B', quizArea: true },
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

  it('a snapshot without the question texture has no texture at all (the model is shown plain)', () => {
    const input = fromQuizModel({ ...attemptModel, textures: [attemptModel.textures[0]!] }, question);
    expect(input?.model.mainTextureUrl).toBeNull();
    expect(input?.model.textures).toEqual([]);
  });
});
