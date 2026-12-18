import type { Meta, StoryObj } from '@storybook/react';
import { useCallback, useMemo, useState } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import { pseudoProps } from '../../../.storybook/pseudo';
import { DateField } from '../../primitives/DateField/DateField';
import { FilterBar, FilterSelect } from './FilterBar';
import { FilterComboBox } from './FilterComboBox';
import { useFilterState, type SearchParamsAdapter } from './useFilterState';

// Boards Filtry / FiltryUkazka: the models listing of a teacher (quick switch, panel with Stav, Autor – several at once
// since #253, a combobox with search since #283, Použití, Upraveno od–do; every change applies at once, no "Zobrazit N" button) and the quiz results of a student (no quick switch). State through useFilterState over an
// in-memory URL, so every story starts the same (the app passes react-router's useSearchParams()).
// Rule for listings (nfr.md 245 kB): never import `@mish/ui/date-field` eagerly there. The stories do, a listing
// loads the panel fields with React.lazy (FilterBar renders them only while the panel is open); listing e2e tests
// check it with `unexpectedListingUiEntries` from `@mish/mf-config/checks`.
const schema = {
  q: { kind: 'text' },
  scope: { kind: 'enum', values: ['all', 'mine', 'mine-drafts'], defaultValue: 'all' },
  state: { kind: 'enum', values: ['all', 'published', 'draft'], defaultValue: 'all' },
  author: { kind: 'values' },
  usage: { kind: 'enum', values: ['any', 'chapter', 'unused'], defaultValue: 'any' },
  from: { kind: 'day' },
  to: { kind: 'day' },
  sort: { kind: 'enum', values: ['updated', 'name'], defaultValue: 'updated' },
} as const;
const panelKeys = ['state', 'author', 'usage', 'from', 'to'] as const;

const texts = {
  label: 'Hledat a filtrovat modely',
  search: 'Hledat modely',
  placeholder: 'Hledat modely, např. femur',
  scope: 'Zobrazit',
  scopes: { all: 'Vše', mine: 'Moje', 'mine-drafts': 'Moje koncepty' },
  filters: 'Filtry',
  active: 'aktivní',
  sort: 'Řadit',
  sorts: { updated: 'Naposledy upraveno', name: 'Název' },
  count: 'Nalezeno 24 modelů',
  clearAll: 'Zrušit vše',
  remove: 'Odebrat filtr',
  state: 'Stav',
  states: { all: 'Vše', published: 'Publikované', draft: 'Koncepty' },
  author: 'Autor',
  authors: { alice: 'alice', dana: 'dana', erik: 'erik' },
  comboPlaceholder: 'Hledat…',
  comboEmpty: 'Nic nenalezeno',
  comboCount: 'Vybráno:',
  usage: 'Použití',
  usages: { any: 'Kdekoli', chapter: 'V kapitole', unused: 'Nikde nepoužité' },
  from: 'Upraveno od',
  to: 'Upraveno do',
  fromChip: 'Upraveno od 1. 11. 2026',
  searchChip: 'Hledání',
};
type Texts = typeof texts;

const options = (labels: Record<string, string>) => Object.entries(labels).map(([id, label]) => ({ id, label }));

function useMemoryParams(initial: string): SearchParamsAdapter {
  const [params, setParams] = useState(() => new URLSearchParams(initial));
  const set = useCallback((next: URLSearchParams) => setParams(new URLSearchParams(next)), []);
  return useMemo(() => [params, set] as const, [params, set]);
}

interface DemoProps {
  texts: Texts;
  url: string;
  teacher: boolean;
  open: boolean;
  /** #425: the listing's request failed. */
  failed?: boolean;
}

function ModelsFilter({ texts: t, url, teacher, open, failed = false }: DemoProps) {
  const { values, update, clear, activeCount } = useFilterState(schema, useMemoryParams(url));
  const chips = [
    ...(values.scope !== 'all' ? [{ id: 'scope', label: t.scopes[values.scope], key: 'scope' as const }] : []),
    ...(values.state !== 'all'
      ? [{ id: 'state', label: `${t.state}: ${t.states[values.state]}`, key: 'state' as const }]
      : []),
    ...(values.from ? [{ id: 'from', label: t.fromChip, key: 'from' as const }] : []),
    ...(values.q ? [{ id: 'q', label: `${t.searchChip}: „${values.q}“`, key: 'q' as const }] : []),
  ].map(({ id, label, key }) => ({ id, label, removeLabel: `${t.remove} ${label}`, onRemove: () => clear([key]) }));
  // One chip per author (#253).
  chips.splice(
    values.scope !== 'all' ? 1 : 0,
    0,
    ...values.author.map((a) => ({
      id: `author:${a}`,
      label: `${t.author}: ${a}`,
      removeLabel: `${t.remove} ${t.author}: ${a}`,
      onRemove: () => update({ author: values.author.filter((x) => x !== a) }),
    })),
  );

  return (
    <FilterBar
      label={t.label}
      search={{
        label: t.search,
        placeholder: t.placeholder,
        value: values.q,
        debounceMs: 300,
        onChange: (q) => update({ q }, { typing: true }),
      }}
      scope={
        teacher
          ? {
              label: t.scope,
              options: options(t.scopes),
              value: values.scope,
              onChange: (scope) => update({ scope: scope as typeof values.scope }),
            }
          : undefined
      }
      panel={
        teacher
          ? {
              buttonLabel: t.filters,
              activeCount: activeCount(panelKeys),
              activeCountLabel: (n) => `${n} ${t.active}`,
              defaultOpen: open,
              children: (
                <>
                  <FilterSelect
                    label={t.state}
                    options={options(t.states)}
                    value={values.state}
                    onChange={(state) => update({ state: state as typeof values.state })}
                  />
                  <FilterComboBox
                    label={t.author}
                    options={options(t.authors)}
                    values={values.author}
                    onChange={(author) => update({ author })}
                    placeholder={t.comboPlaceholder}
                    emptyLabel={t.comboEmpty}
                    selectedCount={(n) => `${t.comboCount} ${n}`}
                  />
                  <FilterSelect
                    label={t.usage}
                    options={options(t.usages)}
                    value={values.usage}
                    onChange={(usage) => update({ usage: usage as typeof values.usage })}
                  />
                  <DateField label={t.from} value={values.from} onChange={(from) => update({ from })} />
                  <DateField label={t.to} value={values.to} onChange={(to) => update({ to })} />
                </>
              ),
            }
          : undefined
      }
      sort={{
        label: t.sort,
        options: options(t.sorts),
        value: values.sort,
        onChange: (sort) => update({ sort: sort as typeof values.sort }),
      }}
      resultCount={t.count}
      failed={failed}
      chips={chips}
      clearAll={{ label: t.clearAll, onClear: () => clear() }}
    />
  );
}

const meta = {
  title: 'Patterns/FilterBar',
  args: { texts, url: 'scope=mine&author=alice', teacher: true, open: false },
  render: (args) => <ModelsFilter {...args} />,
} satisfies Meta<DemoProps>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Teacher: Story = {};
export const PanelOpen: Story = { args: { open: true, url: 'scope=mine&from=2026-11-01&q=femur' } };
/** #253: two authors picked, one chip each. */
export const SeveralAuthors: Story = { args: { open: true, url: 'author=alice&author=dana' } };
export const NoFilters: Story = { args: { url: '' } };
/** Student: no quick switch and no panel (board FiltryUkazka, quiz results). */
export const Student: Story = { args: { teacher: false, url: '' } };
export const Mobile320: Story = { args: { open: true }, tags: ['viewport-320'] };
/** #255: closed panel on a phone: search on top, Filtry and Řadit in two columns below it. */
export const Mobile320Closed: Story = { args: { open: false }, tags: ['viewport-320'] };
/** Pseudo-locale (FE-06): every text comes from props. */
export const PseudoLocale: Story = {
  args: { texts: pseudoProps(texts), open: true },
  globals: { locale: 'pseudo' },
};
export const PseudoLocaleMobile320: Story = { ...PseudoLocale, tags: ['viewport-320'] };

/**
 * #425: the listing's request failed (pass `failed={query.isError && !query.data}`). The count's live region stays in
 * the page but says nothing; the listing's error notification is what a screen reader hears. Looks as Teacher without
 * the count line, so no screenshot of its own.
 */
export const Failed: Story = {
  args: { failed: true },
  tags: ['skip-visual'],
  play: async ({ canvasElement }) => {
    const status = within(canvasElement).getByRole('status');
    await expect(status).toHaveTextContent('');
    await expect(status).toHaveAttribute('aria-live', 'polite');
  },
};

/**
 * Keyboard only (WCAG 2.1.1, 2.4.3): Tab reaches the Filtry button, Enter opens the panel, Escape closes it and
 * focus returns to the button; a chip is removed with Enter and focus moves to the next chip.
 */
export const Keyboard: Story = {
  tags: ['skip-visual'],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const button = canvas.getByRole('button', { name: /^Filtry/ });
    button.focus();
    await userEvent.keyboard('{Enter}');
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    // The panel follows the row: sorting, then the first field of the panel.
    await userEvent.tab();
    await expect(canvas.getByRole('combobox', { name: texts.sort })).toHaveFocus();
    await userEvent.tab();
    await expect(canvas.getByRole('combobox', { name: texts.state })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(button).toHaveFocus();

    canvas.getByRole('button', { name: `${texts.remove} ${texts.scopes.mine}` }).focus();
    await userEvent.keyboard('{Enter}');
    await expect(canvas.getByRole('button', { name: `${texts.remove} ${texts.author}: alice` })).toHaveFocus();
    await expect(canvas.getByRole('button', { name: texts.scopes.all })).toHaveAttribute('aria-pressed', 'true');
  },
};
