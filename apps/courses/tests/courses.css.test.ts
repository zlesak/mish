import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the page from scrolling sideways on a phone (#727) is checked in the stylesheet.
describe('the course editor on a phone', () => {
  it('#727: a long name of an owner or a chapter wraps, the card itself breaks no word', () => {
    const css = fs.readFileSync(path.join(__dirname, '../src/courses.module.css'), 'utf8');
    expect(css).toMatch(/\.ownerName \{[^}]*overflow-wrap: break-word/);
    expect(css).toMatch(/\.resume a \{[^}]*overflow-wrap: anywhere/);
    expect(css).not.toMatch(/\.card \{[^}]*overflow-wrap/);
  });
});

describe('the chapters of a course on a phone (#663)', () => {
  it('a long name of a chapter wraps beside its marker', () => {
    const css = fs.readFileSync(path.join(__dirname, '../src/ChapterTimeline.module.css'), 'utf8');
    expect(css).toMatch(/\.step \{[^}]*grid-template-columns: 2\.5rem minmax\(0, 1fr\)/);
    expect(css).toMatch(/\.name \{[^}]*overflow-wrap: anywhere/);
  });

  it('#664: in the editor the buttons go under the name before its column gets too narrow', () => {
    const css = fs.readFileSync(path.join(__dirname, '../src/ChapterTimeline.module.css'), 'utf8');
    expect(css).toMatch(/\.row > \.text \{[^}]*flex: 1 1 12rem/);
  });
});

describe('#664 the line breaks of a description', () => {
  it('are kept on the course page and in the list', () => {
    const css = fs.readFileSync(path.join(__dirname, '../src/courses.module.css'), 'utf8');
    expect(css).toMatch(/\.lines \{[^}]*white-space: pre-line/);
  });
});
