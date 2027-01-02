// The cheap part: which blocks are paired, which differ and which changed their place. No words are compared here.
import { blockTexts, plainText } from '@mish/content';
import { canonical, dataOf, fields, list, str, isRecord } from './value.js';

export interface Block {
  /** The block as stored. */
  readonly value: unknown;
  /** Its id; a missing or repeated one of a malformed document is made unique. */
  readonly id: string;
  readonly index: number;
  /** Everything but the id. */
  readonly body: string;
  /** The key of the level-1 header it belongs to (its own for that header); null = the introduction. */
  readonly header: string | null;
}

const isSubchapterHeader = (block: unknown) => fields(block)['type'] === 'header' && dataOf(block)['level'] === 1;

export function blockKeys(blocks: readonly unknown[]): string[] {
  const used = new Set<string>();
  return blocks.map((block) => {
    const id = str(fields(block)['id']);
    let key = id;
    for (let n = 2; key === '' || used.has(key); n += 1) key = `${id}#${n}`;
    used.add(key);
    return key;
  });
}

export function readBlocks(content: unknown): Block[] {
  const blocks = list(fields(content)['blocks']);
  const keys = blockKeys(blocks);
  let header: string | null = null;
  return blocks.map((value, index) => {
    const id = keys[index]!;
    if (isSubchapterHeader(value)) header = id;
    const { id: _, ...rest } = fields(value);
    return { value, id, index, body: canonical(isRecord(value) ? rest : value), header };
  });
}

export const titleOf = (block: unknown): string => plainText(str(dataOf(block)['text'])).trim();

/** What pairs two blocks without a common id: the same type and text, or, without text, the same everything. */
function textKey(block: Block): string {
  const texts = blockTexts(block.value);
  return texts.length ? JSON.stringify([fields(block.value)['type'], texts]) : block.body;
}

/** For each newer block the older one it continues: by id, otherwise by equal text, in order. */
export function pairBlocks(older: readonly Block[], newer: readonly Block[]): (Block | undefined)[] {
  const byId = new Map(older.map((block) => [block.id, block]));
  const pairs = newer.map((block) => byId.get(block.id));
  const paired = new Set(pairs);
  const newerIds = new Set(newer.map((block) => block.id));
  const byText = new Map<string, Block[]>();
  for (const block of older) {
    if (newerIds.has(block.id) || paired.has(block)) continue;
    const key = textKey(block);
    const queue = byText.get(key);
    if (queue) queue.push(block);
    else byText.set(key, [block]);
  }
  if (byText.size === 0) return pairs;
  return pairs.map((pair, i) => pair ?? byText.get(textKey(newer[i]!))?.shift());
}
