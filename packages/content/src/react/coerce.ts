// The reader's defence against documents that never passed `parseContent` (stored before M2-5 wired the schema,
// written by a newer editor, damaged): every block is reshaped into the v1 types with safe defaults, and a block it
// cannot read is skipped instead of throwing in render (DEVCR-M2-2 NIT-5). This is about robustness, not safety:
// inline HTML still goes through the whitelist and image sources through the URL check.
import { tidyCredit } from '@mish/content';
import type { ChapterContent, ContentBlock, ListCounterType, ListItem } from '@mish/content';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const COUNTERS: readonly ListCounterType[] = ['numeric', 'lower-roman', 'upper-roman', 'lower-alpha', 'upper-alpha'];

function listItems(v: unknown, depth: number): ListItem[] {
  if (depth > 8) return [];
  return arr(v).flatMap((item): ListItem[] => {
    if (typeof item === 'string') return [{ content: item, items: [] }];
    return isRec(item) ? [{ content: str(item['content']), items: listItems(item['items'], depth + 1) }] : [];
  });
}

function coerceBlock(raw: unknown): ContentBlock | null {
  if (!isRec(raw) || !isRec(raw['data'])) return null;
  const id = str(raw['id']);
  const d = raw['data'];
  switch (raw['type']) {
    case 'paragraph':
      return { id, type: 'paragraph', data: { text: str(d['text']) } };
    case 'header': {
      const level = d['level'];
      return {
        id,
        type: 'header',
        data: { text: str(d['text']), level: level === 1 || level === 2 || level === 3 || level === 4 ? level : 4 },
      };
    }
    case 'list': {
      const meta = isRec(d['meta']) ? d['meta'] : {};
      const counter = COUNTERS.find((c) => c === meta['counterType']);
      const start = meta['start'];
      return {
        id,
        type: 'list',
        data: {
          style: d['style'] === 'ordered' ? 'ordered' : 'unordered',
          meta: {
            ...(counter ? { counterType: counter } : {}),
            ...(Number.isInteger(start) ? { start: start as number } : {}),
          },
          items: listItems(d['items'], 1),
        },
      };
    }
    case 'quote':
      return {
        id,
        type: 'quote',
        data: {
          text: str(d['text']),
          caption: str(d['caption']),
          ...(d['alignment'] === 'center' ? { alignment: 'center' as const } : {}),
        },
      };
    case 'table':
      return {
        id,
        type: 'table',
        data: {
          withHeadings: d['withHeadings'] === true,
          content: arr(d['content'])
            .filter(Array.isArray)
            .map((row) => row.map(str)),
          caption: str(d['caption']),
        },
      };
    case 'code':
      return { id, type: 'code', data: { code: str(d['code']) } };
    case 'image': {
      const file = isRec(d['file']) ? d['file'] : {};
      const credit = tidyCredit(d['credit']);
      const dim = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined);
      return {
        id,
        type: 'image',
        data: {
          // An image by id (R58) keeps its id: the reader resolves it to a `blob:` URL (useChapterImages).
          file: typeof file['imageId'] === 'string' ? { imageId: file['imageId'] } : { url: str(file['url']) },
          ...(dim(d['width']) && dim(d['height']) ? { width: dim(d['width']), height: dim(d['height']) } : {}),
          alt: str(d['alt']),
          caption: str(d['caption']),
          ...(credit ? { credit } : {}),
          withBorder: d['withBorder'] === true,
        },
      };
    }
    case 'unconverted':
      return { id, type: 'unconverted', data: { origin: 'moodle', text: str(d['text']) } };
    default:
      // A block type this version does not know (stored by a newer editor) is skipped, not rendered raw.
      return null;
  }
}

/** The blocks of a document the reader can show, each in the v1 shape. */
export function readableBlocks(content: ChapterContent | unknown): ContentBlock[] {
  const blocks = isRec(content) ? arr(content['blocks']) : [];
  return blocks.map(coerceBlock).filter((b): b is ContentBlock => b !== null);
}
