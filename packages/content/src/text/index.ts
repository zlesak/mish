// Search text of a chapter (#74, R26, SRC-001/003/008): only the text of blocks and table cells, without JSON keys,
// tags or attributes (the old system indexed the raw JSON, SRC-005), normalized to lower case without diacritics
// (mishappfrontend#88), so the query "explorativni" finds "Explorativní".
import { plainText } from '../sanitize/inline.js';

/** Lower case, without diacritics (NFD minus combining marks), whitespace collapsed to single spaces. */
export function normalizeSearchText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

function listTexts(items: unknown, out: string[]): void {
  if (!Array.isArray(items)) return;
  for (const item of items) {
    // Editor.js list 2.x items are objects; the older plugin stored plain strings.
    if (typeof item === 'string') out.push(plainText(item));
    else if (isRecord(item)) {
      out.push(plainText(str(item['content'])));
      listTexts(item['items'], out);
    }
  }
}

/** Readable texts of one block (inline HTML reduced to its text); unknown block types give nothing. */
export function blockTexts(block: unknown): string[] {
  if (!isRecord(block) || !isRecord(block['data'])) return [];
  const data = block['data'];
  const out: string[] = [];
  switch (block['type']) {
    case 'paragraph':
    case 'header':
      out.push(plainText(str(data['text'])));
      break;
    case 'quote':
      out.push(plainText(str(data['text'])), plainText(str(data['caption'])));
      break;
    case 'list':
      listTexts(data['items'], out);
      break;
    case 'table':
      if (Array.isArray(data['content'])) {
        for (const row of data['content'])
          if (Array.isArray(row)) for (const cell of row) out.push(plainText(str(cell)));
      }
      out.push(plainText(str(data['caption'])));
      break;
    case 'image':
      out.push(str(data['alt']), plainText(str(data['caption'])));
      break;
    case 'code':
      out.push(str(data['code']));
      break;
    case 'unconverted':
      out.push(str(data['text']));
      break;
  }
  return out.filter((t) => t.trim() !== '');
}

/**
 * Normalized search text of a chapter document. Lenient on purpose: it reads stored documents of any age (also ones
 * written before the v1 schema) and never throws.
 */
export function extractText(document: unknown): string {
  const blocks = isRecord(document) && Array.isArray(document['blocks']) ? document['blocks'] : [];
  return normalizeSearchText(blocks.flatMap(blockTexts).join(' '));
}

/** Words of a query, normalized; an empty or blank query has none (SRC-003). */
export const searchWords = (query: string): string[] =>
  normalizeSearchText(query)
    .split(' ')
    .filter((w) => w !== '');

/** SRC-001/002: every word of the query is a literal substring of the normalized text; an empty query matches nothing. */
export function matchesSearch(normalizedText: string, query: string): boolean {
  const words = searchWords(query);
  return words.length > 0 && words.every((w) => normalizedText.includes(w));
}
