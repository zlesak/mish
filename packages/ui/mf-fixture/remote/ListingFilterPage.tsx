// A typical listing route with the filter bar (#91), as M2-7/M2-8 will build it: the page template (no header user
// menu, nfr.md condition), the filter bar with its panel fields (FilterSelect, DateField) and chips, state in the
// URL, status badges, the #66 states, pagination, a button and a toast. The search box is the filter bar's own, so
// no TextField. Measures the @mish/ui JavaScript of a listing route (M2-3).
import { AppFooter } from '@mish/ui/app-footer';
import { AppHeader } from '@mish/ui/app-header';
import { Button } from '@mish/ui/button';
import { EmptyState } from '@mish/ui/empty-state';
import { FilterBar, FilterSelect, toUtcDayRange, useBrowserSearchParams, useFilterState } from '@mish/ui/filter-bar';
import { Notification } from '@mish/ui/notification';
import { Page } from '@mish/ui/page';
import { Pagination } from '@mish/ui/pagination';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { showToast } from '@mish/ui/toast';
import { lazy } from 'react';
import { texts } from '../texts';

// The panel's date fields load on the first open of the panel (FilterBar renders panel fields only while open).
const DateField = lazy(() => import('@mish/ui/date-field').then((m) => ({ default: m.DateField })));

const t = texts.filter;
const schema = {
  q: { kind: 'text' },
  scope: { kind: 'enum', values: ['all', 'mine', 'mine-drafts'], defaultValue: 'all' },
  state: { kind: 'enum', values: ['all', 'published', 'draft'], defaultValue: 'all' },
  from: { kind: 'day' },
  to: { kind: 'day' },
  sort: { kind: 'enum', values: ['updated', 'name'], defaultValue: 'updated' },
} as const;

function Filters() {
  const { values, update, clear, activeCount } = useFilterState(schema, useBrowserSearchParams());
  const range = toUtcDayRange(values.from, values.to);
  return (
    <FilterBar
      label={t.label}
      search={{ label: t.search, value: values.q, onChange: (q) => update({ q }, { typing: true }) }}
      scope={{
        label: t.scope,
        value: values.scope,
        options: [
          { id: 'all', label: t.all },
          { id: 'mine', label: t.mine },
          { id: 'mine-drafts', label: t.mineDrafts },
        ],
        onChange: (scope) => update({ scope: scope as typeof values.scope }),
      }}
      panel={{
        buttonLabel: t.filters,
        activeCount: activeCount(['state', 'from', 'to']),
        activeCountLabel: (n) => `${n}`,
        applyLabel: t.show,
        clearLabel: t.clear,
        onClear: () => clear(['state', 'from', 'to']),
        children: (
          <>
            <FilterSelect
              label={t.state}
              value={values.state}
              options={[
                { id: 'all', label: t.all },
                { id: 'published', label: t.published },
                { id: 'draft', label: t.draft },
              ]}
              onChange={(state) => update({ state: state as typeof values.state })}
            />
            <DateField label={t.from} value={values.from} onChange={(from) => update({ from })} />
            <DateField label={t.to} value={values.to} onChange={(to) => update({ to })} />
          </>
        ),
      }}
      sort={{
        label: t.sort,
        value: values.sort,
        options: [
          { id: 'updated', label: t.updated },
          { id: 'name', label: t.name },
        ],
        onChange: (sort) => update({ sort: sort as typeof values.sort }),
      }}
      resultCount={`${t.count} ${range.from ?? ''}`}
      chips={
        values.scope === 'all'
          ? []
          : [{ id: 'scope', label: t.mine, removeLabel: t.remove, onRemove: () => clear(['scope']) }]
      }
      clearAll={{ label: t.clear, onClear: () => clear() }}
    />
  );
}

const l = texts.list;

export default function ListingFilterPage() {
  return (
    <Page
      title={l.title}
      siteName={l.siteName}
      header={
        <AppHeader
          brand={{ label: l.brand, href: '/' }}
          navigationLabel={l.nav}
          skipLinkLabel={l.skip}
          navItems={[{ id: 'models', label: l.models, href: '/?page=listing-filter', isCurrent: true }]}
        />
      }
      footer={
        <AppFooter
          navigationLabel={l.footerNav}
          operator={l.operator}
          contact={{ label: l.contact, href: 'mailto:kontakt@example.invalid' }}
          links={{
            accessibility: { label: l.accessibility, href: '/a' },
            privacy: { label: l.privacy, href: '/p' },
            cookies: { label: l.cookies, href: '/c' },
            licences: { label: l.licences, href: '/l' },
          }}
        />
      }
      headerActions={<Button onPress={() => showToast({ tone: 'success', title: texts.toast })}>{texts.button}</Button>}
    >
      <Filters />
      <Notification tone="info" title={l.info} />
      <Skeleton label={l.loading} rows={1} />
      <StatusBadge tone="success" label={l.status} />
      <EmptyState kind="no-match" title={l.empty} />
      <Pagination
        page={1}
        pageCount={5}
        labels={{ navigation: l.pagination, previous: l.previous, next: l.next, page: (p) => `${l.page} ${p}` }}
      />
    </Page>
  );
}
