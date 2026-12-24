import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// NAV-012: a message names a part by its heading. The heading's own namespace is loaded with the part, so the name
// stands a second time in the namespace of the page; the two must not drift apart.
const COPIES = [
  ['chapters:reader.parts.access', 'access:title'],
  ['chapters:reader.parts.collaborators', 'access:collaborators.title'],
  ['chapters:reader.parts.reach', 'analytics:reach.title'],
  ['models:detail.parts.problemAreas', 'analytics:areas.title'],
  ['models:detail.parts.heatmap', 'analytics:heatmap.title'],
] as const;

function text(lang: string, key: string): unknown {
  const [namespace, dotted] = key.split(':') as [string, string];
  const file = path.join(__dirname, '../locales', lang, `${namespace}.json`);
  const catalog = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  return dotted.split('.').reduce((node, part) => (node as Record<string, unknown> | undefined)?.[part], catalog);
}

describe('the names of the parts of a page', () => {
  it.each(['cs', 'en'])('equal the headings of the parts (%s)', (lang) => {
    for (const [copy, heading] of COPIES) {
      expect(text(lang, heading), heading).toBeTypeOf('string');
      expect(text(lang, copy), copy).toBe(text(lang, heading));
    }
  });
});
