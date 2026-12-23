import type { Model } from '@mish/api-client/models';
import { describe, expect, it } from 'vitest';
import { parseAreasCsv } from '../../src/adapter/areasCsv';
import { fromModelDetail } from '../../src/adapter/modelDetail';

// M2-6: ModelDetail (docs/api/model.yaml `Model`) → ModelViewer input, and the area CSV of FILE-010.

const detail = {
  id: 'm1',
  name: 'Stehenní kost',
  version: 3,
  state: 'published',
  processingState: 'ready',
  model: { id: 'f-model', senseType: 'MODEL' },
  mainTexture: { id: 't-main', textureFileId: 'f-main', isPrimary: true, csvContent: '#ff0000;Ignored' },
  otherTextures: [
    { id: 't-1', name: 'detail', textureFileId: 'f-t1', csvContent: '#ff0000;Head\n#00ff00;Neck' },
    { id: 't-2', textureFileId: 'f-t2', csvContent: '#0000ff;Body' },
    { id: 't-3', textureFileId: 'f-t3', csvContent: null },
  ],
} satisfies Model;

describe('parseAreasCsv (FILE-010, lenient for display)', () => {
  it('reads the FILE-010 example', () => {
    expect(parseAreasCsv('#ff0000;Head\n#00ff00;Neck')).toEqual([
      { color: '#ff0000', name: 'Head' },
      { color: '#00ff00', name: 'Neck' },
    ]);
  });

  it('trims, skips empty lines and accepts \\n, \\r\\n and \\r', () => {
    expect(parseAreasCsv('  #FF0000 ;  Hlavice  \r\n\r\n#00ff00;Krček\r#0000ff;Tělo\n\n')).toEqual([
      { color: '#ff0000', name: 'Hlavice' },
      { color: '#00ff00', name: 'Krček' },
      { color: '#0000ff', name: 'Tělo' },
    ]);
  });

  it('skips what the server would reject instead of failing the viewer (FILE-010 "invalid-row")', () => {
    expect(parseAreasCsv('invalid-row')).toEqual([]);
    expect(parseAreasCsv('#ff0000;Head\ninvalid-row\n#00ff00;Neck;extra\nred;Body\n#00ff00;')).toEqual([
      { color: '#ff0000', name: 'Head' },
    ]);
    expect(parseAreasCsv(null)).toEqual([]);
    expect(parseAreasCsv('#f00;Short')).toEqual([{ color: '#ff0000', name: 'Short' }]);
  });
});

describe('fromModelDetail', () => {
  it('accepts the generated Model type of @mish/api-client (checked by tsc)', () => {
    const fromApi: Model = detail;
    const many: Model[] = [fromApi];
    expect(many.map((m) => fromModelDetail(m)?.model.id)).toEqual(['m1']);
  });

  it('loads the converted GLB when the server has one (viewerFileId, M2-12), the original otherwise', () => {
    expect(fromModelDetail({ ...detail, viewerFileId: 'f-glb' })?.model.url).toBe('/api/models/m1/files/f-glb');
    expect(fromModelDetail({ ...detail, viewerFileId: null })?.model.url).toBe('/api/models/m1/files/f-model');
    // Without a model file there is nothing to show, converted or not.
    expect(fromModelDetail({ ...detail, model: null, viewerFileId: 'f-glb' })).toBeNull();
  });

  it('maps the files to download URLs, the other textures to masks and their CSV to areas (FILE-011)', () => {
    expect(fromModelDetail(detail)).toEqual({
      name: 'Stehenní kost',
      model: {
        id: 'm1',
        url: '/api/models/m1/files/f-model',
        version: 3,
        mainTextureUrl: '/api/models/m1/files/f-main',
        textures: [
          { id: 't-1', url: '/api/models/m1/files/f-t1' },
          { id: 't-2', url: '/api/models/m1/files/f-t2' },
          { id: 't-3', url: '/api/models/m1/files/f-t3' },
        ],
      },
      areas: [
        { textureId: 't-1', color: '#ff0000', label: 'Head', textureName: 'detail' },
        { textureId: 't-1', color: '#00ff00', label: 'Neck', textureName: 'detail' },
        { textureId: 't-2', color: '#0000ff', label: 'Body' },
      ],
    });
  });

  it('never puts a token into the URL; a custom file URL is used as given', () => {
    const input = fromModelDetail(detail, { fileUrl: (m, f) => `https://example.test/${m}/${f}` })!;
    expect(input.model.url).toBe('https://example.test/m1/f-model');
    expect(JSON.stringify(input)).not.toMatch(/token|Bearer/i);
  });

  it('encodes ids into the path and works without textures', () => {
    const input = fromModelDetail({ id: 'a/b', model: { id: 'c d' }, version: 1 })!;
    expect(input.model).toEqual({
      id: 'a/b',
      url: '/api/models/a%2Fb/files/c%20d',
      version: 1,
      mainTextureUrl: null,
      textures: [],
    });
    expect(input.areas).toEqual([]);
  });

  it('a model without id or model file cannot be shown (null → "Model teď není dostupný")', () => {
    expect(fromModelDetail(null)).toBeNull();
    expect(fromModelDetail({ id: 'm1' })).toBeNull();
    expect(fromModelDetail({ model: { id: 'f' } })).toBeNull();
  });

  it('skips a texture without a file and a duplicate texture id', () => {
    const input = fromModelDetail({
      id: 'm1',
      model: { id: 'f' },
      otherTextures: [
        { id: 't', csvContent: '#ff0000;A' },
        { id: 't-1', textureFileId: 'x' },
        { id: 't-1', textureFileId: 'y' },
      ],
    })!;
    expect(input.model.textures).toEqual([{ id: 't-1', url: '/api/models/m1/files/x' }]);
    expect(input.areas).toEqual([]);
  });
});
