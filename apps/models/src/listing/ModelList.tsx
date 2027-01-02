import { keepPreviousData } from '@tanstack/react-query';
import { Link } from 'react-router';
import { useListModels, type QuickModel } from '@mish/api-client/models';
import { useFormat, useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { ListingBody } from '@mish/remote-kit/listing-body';
import { ModelPicture } from '@mish/remote-kit/model-picture';
import { filterChips, useListing, useSeenAuthors } from '@mish/remote-kit/use-listing';
import { EmptyState } from '@mish/ui/empty-state';
import { EntityList, EntityRow } from '@mish/ui/entity-row';
import { FilterBar, SearchNotice } from '@mish/ui/filter-bar';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import { StatusBadge } from '@mish/ui/status-badge';
import { Button, linkButtonClass } from '@mish/ui/button';
import { useProblemText } from '../common/problem';
import { SignedIn } from '../common/SignedIn';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import {
  filterSchema,
  listParams,
  panelKeys,
  studentPanelKeys,
  PAGE_SIZE,
  rememberScope,
  rememberedScope,
  scopes,
  type ModelFilters,
  type Scope,
} from './filters';

// The panel's fields (date fields above all) load on the first open of "Filtry", never with the listing: the listing
// budget (nfr.md, M2-3) holds only without them.
const FilterFields = lazyRetry(() => import('./FilterFields'));

/** `/models`: the listing of models (#23, #91, board MVypis). */
export function ModelList(props: RemoteAppProps) {
  const { t } = useTranslation('models');
  return (
    <SignedIn Page={props.Page} title={t('page.title')}>
      <Listing {...props} />
    </SignedIn>
  );
}

function Listing({ Page, basePath }: RemoteAppProps) {
  const { t } = useTranslation('models');
  const viewer = useViewer();
  const problemText = useProblemText();
  const teacher = viewer.isTeacher;
  const { filters, values, update, setScope, page, pageHref, searchNotice } = useListing(filterSchema, {
    path: basePath,
    // #57: a teacher's Vše / Moje / Moje koncepty is remembered on the device.
    scope: { enabled: teacher, rememberedScope, rememberScope },
  });

  const query = useListModels(listParams(values, { userId: viewer.user?.id, isTeacher: teacher }), {
    query: { placeholderData: keepPreviousData },
  });
  const total = query.data?.total ?? 0;
  // Owners seen so far: the Vlastník select offers them, and keeps the chosen one.
  const owners = useSeenAuthors(query.data, (model) => [
    model.ownerId,
    model.ownerName === null ? t('list.meta.unknownOwner') : model.ownerName,
  ]);
  const scopeLabel = useScopeLabel();

  const chips = useChips({ values, teacher, owners, scopeLabel, update, setScope });

  // Only filters this viewer can set count: a student's link with teacher-only parameters is just the listing.
  const filtered = filters.activeCount(teacher ? ['q', 'scope', ...panelKeys] : ['q', ...studentPanelKeys]) > 0;

  return (
    <Page
      title={t('page.title')}
      actions={
        teacher ? (
          <Link className={linkButtonClass('primary')} to={hrefs.create(basePath)} data-tour="models-create">
            {t('list.upload')}
          </Link>
        ) : undefined
      }
    >
      <FilterBar
        label={t('filters.label')}
        search={{
          label: t('filters.search'),
          placeholder: t('filters.searchPlaceholder'),
          value: values.q,
          // #253: one request per pause in typing, not per letter (the box itself shows every key at once).
          debounceMs: 300,
          onChange: (value) => update({ q: value }, true),
        }}
        {...(teacher
          ? {
              scope: {
                label: t('filters.scope.label'),
                options: scopes.map((id) => ({ id, label: scopeLabel(id) })),
                value: values.scope,
                onChange: setScope,
              },
            }
          : {})}
        panel={{
          buttonLabel: t('filters.panel'),
          activeCount: filters.activeCount(teacher ? panelKeys : studentPanelKeys),
          activeCountLabel: (count) => t('filters.activeCount', { count }),
          children: (
            <LazySection>
              <FilterFields
                values={values}
                teacher={teacher}
                owners={[...owners].map(([id, label]) => ({ id, label }))}
                onChange={(patch) => update(patch)}
              />
            </LazySection>
          ),
        }}
        sort={{
          label: t('filters.sort.label'),
          options: [
            { id: 'name', label: t('filters.sort.name') },
            { id: 'updated', label: t('filters.sort.updated') },
            { id: 'created', label: t('filters.sort.created') },
          ],
          value: values.sort,
          onChange: (id) => update({ sort: id as ModelFilters['sort'] }),
        }}
        resultCount={query.data ? t('list.count', { count: total }) : t('list.counting')}
        // #425 (as #391 in the chapters): after a failure the error below speaks, not "counting" next to it.
        failed={query.isError && !query.data}
        chips={chips}
        clearAll={{ label: t('filters.clearAll'), onClear: () => filters.clear() }}
      />
      <SearchNotice message={searchNotice} />

      <ListingBody
        query={query}
        page={page}
        pageSize={PAGE_SIZE}
        pageHref={pageHref}
        error={{ title: t('list.error'), retry: t('common.retry'), message: problemText }}
        loading={{ label: t('list.loading'), rows: 5, variant: 'row' }}
        pastEnd={{
          title: t('list.pastEnd.title'),
          text: t('list.pastEnd.text'),
          link: (last) => t('list.pastEnd.link', { page: last }),
        }}
        empty={
          filtered ? (
            <EmptyState
              kind="no-match"
              title={t('list.noMatch.title')}
              description={t('list.noMatch.text')}
              action={
                <Button variant="secondary" onPress={() => filters.clear()}>
                  {t('filters.clearAll')}
                </Button>
              }
            />
          ) : (
            <EmptyState
              kind="no-content"
              title={t('list.empty.title')}
              description={teacher ? t('list.empty.teacher') : t('list.empty.student')}
              action={
                teacher ? (
                  <Link className={linkButtonClass('primary')} to={hrefs.create(basePath)}>
                    {t('list.upload')}
                  </Link>
                ) : undefined
              }
            />
          )
        }
        range={(range) => t('list.range', range)}
        pagination={{
          navigation: t('list.pagination.label'),
          previous: t('list.pagination.previous'),
          next: t('list.pagination.next'),
          page: (n) => t('list.pagination.page', { page: n }),
        }}
      >
        <EntityList busy={query.isFetching} data-tour="models-list">
          {query.data?.elements?.map((model) => (
            <ModelRow
              key={model.id}
              model={model}
              basePath={basePath}
              teacher={teacher}
              staff={teacher || viewer.isAdmin}
            />
          ))}
        </EntityList>
      </ListingBody>
    </Page>
  );
}

function useScopeLabel() {
  const { t } = useTranslation('models');
  return (scope: Scope) =>
    scope === 'mine'
      ? t('filters.scope.mine')
      : scope === 'mine-drafts'
        ? t('filters.scope.mineDrafts')
        : t('filters.scope.all');
}

interface ChipSources {
  values: ModelFilters;
  teacher: boolean;
  owners: ReadonlyMap<string, string>;
  scopeLabel: (scope: Scope) => string;
  update: (patch: Partial<ModelFilters>) => void;
  setScope: (scope: string) => void;
}

function useChips({ values, teacher, owners, scopeLabel, update, setScope }: ChipSources) {
  const { t } = useTranslation('models');
  const format = useFormat();
  const day = (value: string) => format.date(`${value}T12:00:00Z`);
  return filterChips<ModelFilters>(
    [
      values.q && { id: 'q', label: t('filters.chip.search', { text: values.q }) },
      teacher &&
        values.scope !== 'all' && { id: 'scope', label: scopeLabel(values.scope), onRemove: () => setScope('all') },
      teacher && {
        id: 'state',
        label: (id) => (id === 'draft' ? t('filters.chip.draft') : t('filters.chip.published')),
      },
      {
        id: 'owner',
        label: (id) => {
          const name = owners.get(id);
          return name === undefined ? t('filters.chip.ownerUnnamed') : t('filters.chip.owner', { name });
        },
      },
      teacher &&
        values.usage && {
          id: 'usage',
          label: values.usage === 'used' ? t('filters.chip.used') : t('filters.chip.unused'),
        },
      teacher && values.from && { id: 'from', label: t('filters.chip.from', { date: day(values.from) }) },
      teacher && values.to && { id: 'to', label: t('filters.chip.to', { date: day(values.to) }) },
    ],
    values,
    { update, removeLabel: (label) => t('filters.remove', { label }) },
  );
}

function ModelRow({
  model,
  basePath,
  teacher,
  staff,
}: {
  model: QuickModel;
  basePath: string;
  teacher: boolean;
  staff: boolean;
}) {
  const { t } = useTranslation('models');
  const format = useFormat();
  const textures = (model.mainTexture ? 1 : 0) + (model.otherTextures?.length ?? 0);
  const name = model.name ?? t('common.unnamed');
  const id = model.id ?? '';
  // Left out (unlike null): the names could not be read, so none is shown.
  const owner =
    model.ownerName === undefined
      ? null
      : (model.ownerName ?? (staff && model.ownerId ? t('list.meta.unknownOwner') : null));
  return (
    <EntityRow
      picture={model.pictureId ? <ModelPicture modelId={id} pictureId={model.pictureId} /> : undefined}
      title={<Link to={hrefs.detail(basePath, id)}>{name}</Link>}
      badges={[
        teacher ? (
          <StatusBadge
            key="state"
            tone={model.state === 'published' ? 'success' : 'neutral'}
            label={model.state === 'published' ? t('state.published') : t('state.draft')}
          />
        ) : null,
      ]}
      meta={[
        { label: t('list.meta.textures'), value: format.number(textures) },
        owner ? { label: t('list.meta.owner'), value: owner } : null,
        model.updated ? { label: t('list.meta.updated'), value: format.date(model.updated) } : null,
      ]}
    />
  );
}
