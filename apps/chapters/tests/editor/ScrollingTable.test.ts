// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { Document } from '@tiptap/extension-document';
import { Paragraph } from '@tiptap/extension-paragraph';
import { TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { Text } from '@tiptap/extension-text';
import { describe, expect, it } from 'vitest';
import { ScrollingTable } from '../../src/editor/content/extensions';

const TABLE = '<table><tbody><tr><th><p>Sval</p></th></tr><tr><td><p>sval</p></td></tr></tbody></table>';

describe('a table in the editor', () => {
  it('#727: stands in its own scrolling box on the screen, the HTML the content is read from stays a plain table', () => {
    const editor = new Editor({
      extensions: [Document, Paragraph, Text, ScrollingTable, TableRow, TableHeader, TableCell],
      content: TABLE,
    });
    expect(editor.view.dom.querySelectorAll('.tableWrapper > table > tbody > tr')).toHaveLength(2);
    expect(editor.getHTML()).not.toContain('tableWrapper');
    expect(editor.getHTML()).toMatch(/^<table/);
    editor.destroy();
  });
});
