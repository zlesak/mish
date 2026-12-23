// A new picture that stands in for one of the model's current tree (`replacesUploadId`, MOD-029).
import { describe, expect, it } from 'vitest';
import {
  checkReplacements,
  draftTextures,
  replacedFiles,
  type InputFileDesc,
  type ModelFileNode,
} from '../src/index.js';

const current: ModelFileNode = {
  id: 'f-obj',
  name: 'a.obj',
  senseType: 'MODEL',
  relatedFiles: [{ id: 'f-a', name: 'a.png', senseType: 'OTHER_TEXTURE', relatedFiles: [] }],
};
const tree: InputFileDesc = {
  uploadId: 'f-obj',
  fileSenseType: 'MODEL',
  relatedFiles: [{ uploadId: 'u-1', fileSenseType: 'OTHER_TEXTURE', replacesUploadId: 'f-a' }],
};

describe('replacements of a tree', () => {
  it('a new picture may replace a current one; the drafts carry it to the pairing', () => {
    expect(checkReplacements(tree, current)).toEqual([]);
    const stored: ModelFileNode = {
      ...current,
      relatedFiles: [{ id: 'u-1', name: 'Svaly', senseType: 'OTHER_TEXTURE', relatedFiles: [] }],
    };
    const drafts = draftTextures(
      stored,
      () => null,
      () => null,
      replacedFiles(tree),
    );
    expect(drafts.otherTextures[0]).toMatchObject({ textureFileId: 'u-1', replacesFileId: 'f-a' });
  });

  it('a model without files has nothing to replace', () => {
    expect(checkReplacements(tree, null)).toEqual([
      {
        code: 'REPLACES_UPLOAD_INVALID',
        severity: 'error',
        pointer: '/files/relatedFiles/0/replacesUploadId',
        params: { reason: 'NOT_CURRENT_TEXTURE' },
      },
    ]);
  });
});
