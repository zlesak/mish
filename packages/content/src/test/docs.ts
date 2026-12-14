// Builders of small chapter documents for tests.
import type { ChapterContent, ContentBlock, HeaderBlock, ImageBlock, TableBlock } from '../types.js';

export const PNG_1PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

export const doc = (...blocks: ContentBlock[]): ChapterContent => ({ blocks });
export const p = (id: string, text: string): ContentBlock => ({ id, type: 'paragraph', data: { text } });
export const h = (id: string, level: HeaderBlock['data']['level'], text: string): HeaderBlock => ({
  id,
  type: 'header',
  data: { text, level },
});
export const img = (id: string, alt: string, caption = ''): ImageBlock => ({
  id,
  type: 'image',
  data: { file: { url: PNG_1PX }, alt, caption },
});
export const table = (id: string, data: Partial<TableBlock['data']> = {}): TableBlock => ({
  id,
  type: 'table',
  data: {
    withHeadings: true,
    content: [
      ['Barva', 'Oblast'],
      ['#ff0000', 'kost'],
    ],
    caption: 'Oblasti',
    ...data,
  },
});
export const area = (modelId: string, textureId: string, areaId: string, text: string) =>
  `<mark class="texture-link" data-model-id="${modelId}" data-texture-id="${textureId}" data-area-id="${areaId}">${text}</mark>`;
