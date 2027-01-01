// Search in the guides (#1060, DOC-009): titles, headings and texts. A guide should have every word of the query,
// compared as the words of a title are (`matchWord`: case, diacritics, Czech endings); when none has, the ones with the
// most of them are given. Runs in the browser over the guides the reader may read.
import { blockTexts, normalizeWithMap, originalRange, plainText, type NormalizedText } from '@mish/content';
import { fold, hasWord, matchWord, type DocsEntry, type DocsGuide } from './guide';

/** A folded text with its words, as `hasWord` takes them. */
interface Haystack {
  text: string;
  words: string[];
}
const haystack = (folded: string): Haystack => ({ text: folded, words: folded.split(/[^\p{L}\p{N}]+/u) });
const has = ({ text, words }: Haystack, word: string) => matchWord(text, words, word) !== null;
const covers = (text: Haystack, words: readonly string[]) => words.every((word) => has(text, word));

/** The text before the first heading (`id` null) or one heading with what follows it. */
export interface GuideSection {
  id: string | null;
  heading: string;
  text: string;
  /** Both folded once, as they are searched at every letter typed. */
  headingFolded: Haystack;
  textFolded: Haystack & Pick<NormalizedText, 'map'>;
}

export interface SearchHit {
  entry: DocsEntry;
  /** How many of the words the guide has; fewer than all only when no guide has them all. */
  found: number;
  /** How many of those are there only in a looser form. */
  loose: number;
  /** 0: they are in the title, 1: in the title and the headings, 2: elsewhere. */
  rank: 0 | 1 | 2;
  /** Orders the guides that are otherwise equal: where and how often the words are. */
  weight: number;
  /** The heading block the hit is under, null = the top of the guide. */
  sectionId: string | null;
  heading: string;
  /** A short piece of the guide's text with a word of the query; empty = show the summary. */
  snippet: string;
}

const BEFORE = 60;
const AFTER = 100;

/** Short words of a question that say nothing about what is looked for (folded). */
const COMMON = new Set(
  (
    'a i o u v s k z na do po za od ze ve ke se si je to ta ten ze by pro pri pred jak co kde kdy proc nebo ' +
    'mi me muj sve svuj jsem jsou mam mit muzu lze 3d'
  ).split(' '),
);

/** A query is a few words: more of a pasted text is not searched for, as every word is looked for in every guide. */
export const MAX_QUERY_LENGTH = 200;
const MAX_WORDS = 10;

/**
 * The words looked for, each once: without punctuation around them and without common words, unless there is nothing
 * else.
 */
export function queryWords(query: string): string[] {
  const words = fold(query.slice(0, MAX_QUERY_LENGTH))
    .split(/\s+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(Boolean);
  const telling = words.filter((word) => !COMMON.has(word));
  return [...new Set(telling.length ? telling : words)].slice(0, MAX_WORDS);
}

/** Where the normalized `text` first has `word`, -1 = nowhere: as typed, else the first word that is a form of it. */
function position(text: string, word: string): number {
  const typed = text.indexOf(word);
  if (typed >= 0) return typed;
  const tokens = [...text.matchAll(/[\p{L}\p{N}]+/gu)];
  const match =
    tokens.find(([token]) => hasWord(token, [token], word)) ??
    tokens.find(([token]) => matchWord(token, [token], word) !== null);
  return match?.index ?? -1;
}

export function guideSections(blocks: DocsGuide['blocks']): GuideSection[] {
  const parts: { id: string | null; heading: string; texts: string[] }[] = [{ id: null, heading: '', texts: [] }];
  for (const block of blocks) {
    if (block.type === 'header') parts.push({ id: block.id, heading: plainText(block.data.text), texts: [] });
    // Of a picture only the caption is text on the page.
    else if (block.type === 'image') parts.at(-1)!.texts.push(plainText(block.data.caption ?? ''));
    else parts.at(-1)!.texts.push(...blockTexts(block));
  }
  return parts.map(({ id, heading, texts }) => {
    const text = texts.join(' ').replace(/\s+/g, ' ').trim();
    const folded = normalizeWithMap(text);
    return {
      id,
      heading,
      text,
      headingFolded: haystack(fold(heading)),
      textFolded: { ...haystack(folded.text), map: folded.map },
    };
  });
}

/** The text around the first of `words` found in the section, cut between words. */
function snippet({ text, textFolded }: GuideSection, words: readonly string[]): string {
  const found = words.map((word) => position(textFolded.text, word)).filter((at) => at >= 0);
  const first = Math.min(...found);
  const at = found.length ? originalRange(textFolded.map, textFolded.text.length, first, first + 1).start : 0;
  let start = Math.max(0, at - BEFORE);
  if (start > 0) start = text.indexOf(' ', start - 1) + 1 || at;
  if (start > at) start = at;
  let end = Math.min(text.length, at + AFTER);
  if (end < text.length) end = Math.max(text.lastIndexOf(' ', end), at) || end;
  return `${start > 0 ? '… ' : ''}${text.slice(start, end)}${end < text.length ? ' …' : ''}`;
}

function hit(entry: DocsEntry, sections: readonly GuideSection[], words: readonly string[]): SearchHit | null {
  const title = haystack(fold(entry.title));
  const summary = haystack(fold(entry.summary));
  const headings = haystack(sections.map((section) => section.headingFolded.text).join(' '));
  const text = haystack(sections.map((section) => section.textFolded.text).join(' '));
  const all = haystack([title, summary, headings, text].map((part) => part.text).join(' '));
  const matches = words.map((word) => [word, matchWord(all.text, all.words, word)] as const).filter(([, how]) => how);
  if (!matches.length) return null;
  const there = matches.map(([word]) => word);
  const titled = covers(title, there);
  const rank = titled ? 0 : covers(haystack(`${title.text} ${headings.text}`), there) ? 1 : 2;
  const inSection = (section: GuideSection, word: string) =>
    has(section.headingFolded, word) || has(section.textFolded, word);
  const weight = there.reduce(
    (sum, word) =>
      sum +
      (has(title, word) ? 8 : 0) +
      (has(summary, word) ? 3 : 0) +
      (has(headings, word) ? 3 : 0) +
      Math.min(3, text.words.filter((other) => has(haystack(other), word)).length),
    sections.some((section) => there.every((word) => inSection(section, word))) ? 4 : 0,
  );
  const result = {
    entry,
    found: there.length,
    loose: matches.filter(([, how]) => how === 'loose').length,
    rank,
    weight,
    sectionId: null,
    heading: '',
    snippet: '',
  } as const;
  if (titled) return result;
  // The section that has the most of the words, a heading counting more than the text.
  const score = (section: GuideSection) =>
    there.reduce(
      (sum, word) => sum + (has(section.headingFolded, word) ? 100 : 0) + (has(section.textFolded, word) ? 1 : 0),
      0,
    );
  const best = sections.reduce<GuideSection | undefined>(
    (found, section) => (score(section) > (found ? score(found) : 0) ? section : found),
    undefined,
  );
  if (!best) return result;
  return { ...result, sectionId: best.id, heading: best.heading, snippet: snippet(best, there) };
}

/**
 * The hits among `entries`: the guides with every word, else the ones with the most of them. Closer forms come before
 * looser ones, then titles before headings before texts, then by weight, otherwise in the order given. A guide whose
 * text is not in `texts` (not loaded) is searched in its title and summary.
 */
export function searchGuides(
  entries: readonly DocsEntry[],
  texts: ReadonlyMap<string, readonly GuideSection[]>,
  words: readonly string[],
): SearchHit[] {
  const hits = entries.flatMap((entry) => hit(entry, texts.get(entry.id) ?? [], words) ?? []);
  const most = Math.max(0, ...hits.map((h) => h.found));
  return hits
    .filter((h) => h.found === most)
    .sort((a, b) => a.loose - b.loose || a.rank - b.rank || b.weight - a.weight);
}
