import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import { pseudoProps } from '../../../.storybook/pseudo';
import { FilterComboBox } from './FilterComboBox';

// #283: which field a panel uses. A filter with a few fixed values (Stav: publikováno / koncept) stays a group of
// checkboxes (`FilterMultiSelect`) or a `FilterSelect`; a filter with many values (Autor, Model, Kapitola, Kvíz,
// Student: tens to thousands) is a `FilterComboBox`: you type, the list narrows (case and diacritics ignored), the
// picked values are chips of the filter bar under the panel and the field keeps its height. The visual tests render the closed
// field; the open list is covered by the interaction stories and the unit tests.
const texts = {
  label: 'Autor',
  placeholder: 'Hledat…',
  emptyLabel: 'Nic nenalezeno',
  countText: 'Vybráno:',
};
type Texts = typeof texts;

const names = [
  'Alžběta Černá',
  'Dana Nováková',
  'Erik Šimek',
  'Filip Dvořák',
  'Gabriela Horáková',
  'Hana Králová',
  'Ivo Svoboda',
  'Jana Němcová',
];
const authors = names.map((label, index) => ({ id: `u${index}`, label }));
const many = Array.from({ length: 300 }, (_, i) => ({ id: `m${i}`, label: `Autor ${String(i + 1).padStart(3, '0')}` }));

interface DemoProps {
  texts: Texts;
  initial: string[];
  options: { id: string; label: string }[];
}

function Demo({ texts: t, initial, options }: DemoProps) {
  const [values, setValues] = useState(initial);
  return (
    <div style={{ maxInlineSize: '24rem' }}>
      <FilterComboBox
        label={t.label}
        placeholder={t.placeholder}
        emptyLabel={t.emptyLabel}
        selectedCount={(n) => `${t.countText} ${n}`}
        options={options}
        values={values}
        onChange={setValues}
      />
    </div>
  );
}

const meta = {
  title: 'Patterns/FilterBar/FilterComboBox',
  args: { texts, initial: [], options: authors },
  render: (args) => <Demo {...args} />,
} satisfies Meta<DemoProps>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};
export const SeveralPicked: Story = { args: { initial: ['u0', 'u2', 'u5'] } };
/** Many picked: the field keeps its height, the filter bar chips show them. */
export const ManyPicked: Story = { args: { initial: names.map((_, i) => `u${i}`), options: authors } };
/** A value from a shared link that the options do not contain: still counted. */
export const UnknownPicked: Story = { args: { initial: ['gone', 'u1'] } };
/** Hundreds of options: the field is as tall as with three. */
export const HundredsOfOptions: Story = { args: { options: many } };
export const Mobile320: Story = { args: { initial: ['u0', 'u2', 'u5'] }, tags: ['viewport-320'] };
export const PseudoLocale: Story = {
  args: { texts: pseudoProps(texts), initial: ['u0', 'u2'] },
  globals: { locale: 'pseudo' },
};
export const PseudoLocaleMobile320: Story = { ...PseudoLocale, tags: ['viewport-320'] };

/** Typing narrows the list without diacritics and case; Enter picks; the box then shows the count. */
export const Keyboard: Story = {
  tags: ['skip-visual'],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const box = canvas.getByRole('combobox', { name: texts.label });
    await userEvent.click(box);
    await userEvent.keyboard('cerna');
    const list = within(document.body).getByRole('listbox');
    await expect(within(list).getAllByRole('option')).toHaveLength(1);
    await userEvent.keyboard('{ArrowDown}{Enter}');
    await expect(canvas.getByPlaceholderText(`${texts.countText} 1`)).toBeTruthy();
  },
};
