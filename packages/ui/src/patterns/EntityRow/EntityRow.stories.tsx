import type { Meta, StoryObj } from '@storybook/react';
import { pseudoProps } from '../../../.storybook/pseudo';
import { StatusBadge } from '../../primitives/StatusBadge/StatusBadge';
import { EntityList, EntityRow } from './EntityRow';

/** A plain shape on a transparent background in place of a model's picture. */
const PICTURE = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="96"><rect x="24" y="36" width="80" height="24" rx="12" fill="#b9a88f"/></svg>',
)}`;

const texts = {
  published: 'Publikováno',
  draft: 'Koncept',
  timed: 'Na čas 10 min',
  models: 'Modely',
  author: 'Autor',
  updated: 'Upraveno',
  chapter: 'Kapitola',
  chapters: '3 kapitoly',
  own: 'Vlastníte',
  edit: 'Upravit',
  longDescription:
    'Kosti pánve, stehna, bérce a nohy, jejich tvar, orientační body a kloubní spojení. Kapitoly na sebe navazují v pořadí, ve kterém se dolní končetina vyšetřuje: od pánve k prstům nohy.',
  description: 'Kosti pánve, stehna, bérce a nohy.',
  rows: [
    {
      id: '1',
      title: 'Osteologie dolní končetiny',
      author: 'alice',
      updated: '26. 11. 2026',
    },
    { id: '2', title: 'Kloubní spojení pánve', author: 'alice', updated: '24. 11. 2026' },
  ],
};

interface EntityRowStoryArgs {
  pictures: boolean;
  texts: typeof texts;
}

const meta = {
  title: 'Patterns/EntityRow',
  args: { pictures: false, texts },
  render: ({ pictures, texts: t }) => (
    <EntityList>
      {t.rows.map((row, index) => (
        <EntityRow
          key={row.id}
          title={<a href={`#item-${row.id}`}>{row.title}</a>}
          badges={[
            <StatusBadge key="state" tone={index ? 'neutral' : 'success'} label={index ? t.draft : t.published} />,
            index ? <StatusBadge key="time" tone="info" label={t.timed} /> : null,
          ]}
          description={index ? undefined : t.description}
          meta={[
            { label: t.models, value: 2 },
            { label: t.author, value: row.author },
            { label: t.updated, value: row.updated },
            index ? { label: t.chapter, value: <a href="#chapter">{t.rows[0]!.title}</a> } : null,
          ]}
          picture={pictures ? <img src={PICTURE} alt="" /> : undefined}
        />
      ))}
    </EntityList>
  ),
} satisfies Meta<EntityRowStoryArgs>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const WithPictures: Story = { args: { pictures: true } };
export const Mobile320: Story = { tags: ['viewport-320'] };
export const WithPicturesMobile320: Story = { ...WithPictures, tags: ['viewport-320'] };
export const PseudoLocaleMobile320: Story = {
  args: { pictures: true, texts: pseudoProps(texts) },
  globals: { locale: 'pseudo' },
  tags: ['viewport-320'],
};

/** Details that say what they are, a two-line description and a control of the item (the list of courses). */
export const WithActions: Story = {
  render: ({ texts: t }) => (
    <EntityList>
      {t.rows.map((row, index) => (
        <EntityRow
          key={row.id}
          title={<a href={`#item-${row.id}`}>{row.title}</a>}
          badges={[<StatusBadge key="state" tone="success" label={t.published} />]}
          description={index ? t.description : t.longDescription}
          clampDescription
          meta={[{ value: t.chapters }, index ? null : { value: t.own }]}
          action={<a href={`#edit-${row.id}`}>{t.edit}</a>}
        />
      ))}
    </EntityList>
  ),
};
export const WithActionsMobile320: Story = { ...WithActions, tags: ['viewport-320'] };
