import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { area, doc, h, img, p, table } from '../test/docs.js';
import legacy from '../test/fixtures/legacy-chapter.json' with { type: 'json' };
import { XSS_CORPUS } from '../test/xss-corpus.js';
import type { AreaRef, ChapterContent } from '../types.js';
import { ContentView } from './ContentView.js';

const COLORS: Readonly<Record<string, string>> = { 'a-red': '#ff0000', 'a-green': '#00ff00' };
const available = (ref: AreaRef) => COLORS[ref.areaId] ?? null;

/** Every v1 block type with formatting, links, an area link and a missing area (plain text). */
const chapter: ChapterContent = doc(
  h('s1', 1, 'Lebka'),
  p(
    's1p1',
    `Lebka chrání <b>mozek</b> a nese <i>smyslové orgány</i>. Na modelu ukáže ${area('skull', 'tex1', 'a-red', 'čelní kost')} ` +
      `i ${area('skull', 'tex1', 'a-green', 'temenní kost')}; odkaz na ${area('skull', 'tex1', 'a-gone', 'zrušenou oblast')} zůstane textem.`,
  ),
  h('s1a', 2, 'Kosti mozkovny'),
  {
    id: 's1l',
    type: 'list',
    data: {
      style: 'ordered',
      meta: { counterType: 'numeric' },
      items: [
        { content: 'kost čelní', items: [] },
        { content: 'kosti temenní', items: [{ content: '<u>pravá</u> a levá', items: [] }] },
        { content: 'kost týlní<br>s velkým otvorem', items: [] },
      ],
    },
  },
  { id: 's1q', type: 'quote', data: { text: 'Anatomie je základ medicíny.', caption: 'Učebnice anatomie' } },
  table('s1t', {
    content: [
      ['Barva', 'Oblast', 'Poznámka k oblasti, která je delší, aby tabulka na úzkém displeji přetekla'],
      ['#c0392b', 'kost čelní', 'os frontale'],
      ['#1e8449', 'kost temenní', 'os parietale'],
    ],
    caption: 'Oblasti textury lebky',
  }),
  img('s1i', 'Lebka zepředu, schematický obrázek', 'Obr. 1: <i>Lebka</i>'),
  {
    id: 's1c',
    type: 'code',
    data: { code: 'const kosti = ["frontale", "parietale"]; // dlouhý řádek kódu, který se na úzkém displeji posouvá' },
  },
  h('s2', 1, 'Páteř'),
  p(
    's2p',
    'Více v <a href="https://example.org/atlas">atlasu kostí</a> nebo <a href="mailto:ucitel@example.org">napište vyučujícímu</a>.',
  ),
  { id: 's2u', type: 'unconverted', data: { origin: 'moodle', text: 'Interaktivní prvek, který import nepřevedl.' } },
);

const meta: Meta<typeof ContentView> = {
  title: 'Content/ContentView',
  component: ContentView,
  args: { content: chapter, areaColor: available, onAreaSelect: () => {} },
};
export default meta;

type Story = StoryObj<typeof ContentView>;

export const Chapter: Story = {};

/** Area links: activating one shows which area the scene would highlight. */
export const AreaLinks: Story = {
  render: function AreaLinksStory(args) {
    const [selected, setSelected] = useState<AreaRef | null>(null);
    return (
      <div>
        <ContentView {...args} onAreaSelect={setSelected} areaSelected={(a) => a.areaId === selected?.areaId} />
        <output aria-live="polite">
          {selected ? `${selected.modelId} / ${selected.textureId} / ${selected.areaId}` : ''}
        </output>
      </div>
    );
  },
  args: { content: doc(p('a', chapter.blocks[1]!.type === 'paragraph' ? chapter.blocks[1]!.data.text : '')) },
};

/** Student without a scene (or before it loads): every area link is plain text. */
export const WithoutScene: Story = { args: { onAreaSelect: undefined } };

/** A document of the old system as stored (no alt on images, old inline markup), rendered without the schema. */
export const OldSystemDocument: Story = { args: { content: legacy as unknown as ChapterContent } };

/** The XSS corpus rendered without the schema: nothing executes, only text and allowed markup remain. */
export const XssCorpus: Story = {
  args: { content: doc(...XSS_CORPUS.map((s, i) => p(`x${i}`, `${s.name}: ${s.html}`))) },
};

/**
 * DEVCR-M2-2 probe (MINOR-2): link and area link whose text is only a space. They render as text, so axe finds no
 * button or link without a name.
 */
export const BlankLinkText: Story = {
  args: {
    content: doc(
      p(
        'z',
        'Kost <mark class="texture-link" data-model-id="m1" data-texture-id="t1" data-area-id="a1"> </mark> a <a href="https://example.org"> </a>',
      ),
    ),
  },
};

const LONG_NAME =
  'Nejneobhospodařovávatelnějšímikardiovaskulárněgastrointestinálněneurofyziologickoelektroencefalograf';

/**
 * #727: a table on a phone (jsdom has no layout, so the check runs here, in test-storybook's browser). An ordinary word
 * never breaks, the table scrolls in its box instead and the page does not; a word longer than the box is wide wraps
 * inside the box; a copied row keeps its columns apart.
 */
export const TableOnAPhone: Story = {
  args: {
    content: doc(
      table('t', {
        content: [
          ['Vrstva', 'Tloušťka', 'Poznámka', 'Funkce'],
          ['Endokard', 'tenká', 'Vystýlá dutiny srdce', 'ochranná'],
          [LONG_NAME, 'silná', 'Zajišťuje stahy', 'kontraktilní'],
        ],
      }),
    ),
  },
  decorators: [
    (Content) => (
      <div style={{ inlineSize: '18rem' }}>
        <Content />
      </div>
    ),
  ],
  play: ({ canvasElement }) => {
    const box = canvasElement.querySelector('table')!.parentElement!;
    if (box.scrollWidth <= box.clientWidth) throw new Error('the table does not scroll in its box');
    if (canvasElement.scrollWidth > canvasElement.clientWidth) throw new Error('the page is wider than the screen');
    const selection = getSelection()!;
    selection.selectAllChildren(box.querySelector('tr')!);
    const copied = selection.toString().trim();
    selection.removeAllRanges();
    if (copied !== 'Vrstva\tTloušťka\tPoznámka\tFunkce') throw new Error(`a copied row lost its columns: ${copied}`);
    const lines = (text: Node, start: number, end: number) => {
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, end);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    };
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      for (const word of text.textContent!.matchAll(/\S+/g)) {
        const count = lines(text, word.index, word.index + word[0].length);
        if (word[0] === LONG_NAME) {
          const cell = text.parentElement!.closest('td')!;
          if (count < 2 || cell.offsetWidth > box.clientWidth + 1) throw new Error('the long word does not wrap');
        } else if (count !== 1) throw new Error(`the word "${word[0]}" breaks`);
      }
    }
  },
};
