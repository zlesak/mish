import { lazy, useEffect, useRef, useState } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { useListModels, type QuickModel } from '@mish/api-client/models';
import { useFormat, useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { EmptyState } from '@mish/ui/empty-state';
import { FilterBar, useFilterState, writeFilters, type FilterChip } from '@mish/ui/filter-bar';
import { Notification } from '@mish/ui/notification';
import { Pagination } from '@mish/ui/pagination';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { Button } from '@mish/ui/button';
import { useProblemText } from '../common/problem';
import { SignedIn } from '../common/SignedIn';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import {
  filterSchema,
  listParams,
  pageOf,
  panelKeys,
  studentPanelKeys,
  PAGE_SIZE,
  rememberScope,
  rememberedScope,
  scopes,
  type ModelFilters,
  type Scope,
} from './filters';
import links from '../common/links.module.css';
import styles from './ModelList.module.css';

// The panel's fields (date fields above all) load on the first open of "Filtry", never with the listing: the listing
// budget (nfr.md, M2-3) holds only without them.
const FilterFields = lazy(() => import('./FilterFields'));

const storage = () => (typeof window === 'undefined' ? undefined : window.localStorage);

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
  const format = useFormat();
  const viewer = useViewer();
  const problemText = useProblemText();
  const [params, setParams] = useSearchParams();
  const filters = useFilterState(filterSchema, [params, setParams]);
  const { values } = filters;
  const teacher = viewer.isTeacher;

  // #57: a teacher's Vše / Moje / Moje koncepty is remembered on the device. Applied once to a listing opened without
  // a scope in its URL, replacing the history entry (Back must not land on the unfiltered listing).
  const appliedRef = useRef(false);
  useEffect(() => {
    if (appliedRef.current || !teacher) return;
    appliedRef.current = true;
    const scope = rememberedScope(storage());
    if (scope && scope !== 'all' && !params.has('rozsah'))
      setParams(writeFilters(filterSchema, { rozsah: scope }, params), { replace: true });
  }, [teacher, params, setParams]);

  const query = useListModels(listParams(values, { userId: viewer.user?.id, isTeacher: teacher }), {
    query: { placeholderData: keepPreviousData },
  });
  const page = pageOf(values);
  const total = query.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const elements = query.data?.elements ?? [];

  // Authors seen so far (the users directory is M2-9's): the Autor select offers them, and keeps the chosen one.
  // Collected while rendering a new page of results (React's "adjust state on a prop change" pattern).
  const [authors, setAuthors] = useState<{ from: unknown; map: ReadonlyMap<string, string> }>(() => ({
    from: null,
    map: new Map(),
  }));
  if (query.data && authors.from !== query.data) {
    const map = new Map(authors.map);
    for (const model of elements) if (model.creatorId) map.set(model.creatorId, model.creatorName ?? model.creatorId);
    setAuthors({ from: query.data, map });
  }

  const update = (patch: Partial<ModelFilters>, typing = false) => filters.update({ ...patch, strana: '' }, { typing });

  const chips: FilterChip[] = [];
  const chip = (id: string, label: string, onRemove = () => update({ [id]: '' })) =>
    chips.push({ id, label, removeLabel: t('filters.remove', { label }), onRemove });
  // #253: one chip per value of a multi-value criterion; removing it keeps the other values.
  const valueChips = (key: 'stav' | 'autor', label: (id: string) => string) => {
    for (const id of values[key])
      chip(`${key}:${id}`, label(id), () => update({ [key]: values[key].filter((v) => v !== id) }));
  };
  if (values.hledat) chip('hledat', t('filters.chip.search', { text: values.hledat }));
  if (teacher && values.rozsah !== 'all')
    chips.push({
      id: 'rozsah',
      label: scopeLabel(values.rozsah),
      removeLabel: t('filters.remove', { label: scopeLabel(values.rozsah) }),
      onRemove: () => setScope('all'),
    });
  if (teacher) valueChips('stav', (id) => (id === 'draft' ? t('filters.chip.draft') : t('filters.chip.published')));
  valueChips('autor', (id) => t('filters.chip.author', { name: authors.map.get(id) ?? id }));
  if (teacher && values.pouziti)
    chip('pouziti', values.pouziti === 'used' ? t('filters.chip.used') : t('filters.chip.unused'));
  if (teacher && values.od) chip('od', t('filters.chip.from', { date: format.date(`${values.od}T12:00:00Z`) }));
  if (teacher && values.do) chip('do', t('filters.chip.to', { date: format.date(`${values.do}T12:00:00Z`) }));

  function scopeLabel(scope: Scope) {
    return scope === 'mine'
      ? t('filters.scope.mine')
      : scope === 'mine-drafts'
        ? t('filters.scope.mineDrafts')
        : t('filters.scope.all');
  }
  function setScope(scope: string) {
    rememberScope(storage(), scope as Scope);
    update({ rozsah: scope as Scope });
  }

  const from = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(total, page * PAGE_SIZE);
  // Only filters this viewer can set count: a student's link with teacher-only parameters is just the listing.
  const filtered =
    filters.activeCount(teacher ? ['hledat', 'rozsah', ...panelKeys] : ['hledat', ...studentPanelKeys]) > 0;
  const pageHref = (n: number) => {
    const next = writeFilters(filterSchema, { strana: n > 1 ? String(n) : '' }, params).toString();
    return next ? `?${next}` : basePath;
  };

  return (
    <Page
      title={t('page.title')}
      actions={
        teacher ? (
          <Link className={links.primaryLink} to={hrefs.create(basePath)}>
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
          value: values.hledat,
          // #253: one request per pause in typing, not per letter (the box itself shows every key at once).
          debounceMs: 300,
          onChange: (value) => update({ hledat: value }, true),
        }}
        {...(teacher
          ? {
              scope: {
                label: t('filters.scope.label'),
                options: scopes.map((id) => ({ id, label: scopeLabel(id) })),
                value: values.rozsah,
                onChange: setScope,
              },
            }
          : {})}
        panel={{
          buttonLabel: t('filters.panel'),
          activeCount: filters.activeCount(teacher ? panelKeys : studentPanelKeys),
          activeCountLabel: (count) => t('filters.activeCount', { count }),
          children: (
            <FilterFields
              values={values}
              teacher={teacher}
              authors={[...authors.map].map(([id, label]) => ({ id, label }))}
              onChange={(patch) => update(patch)}
            />
          ),
        }}
        sort={{
          label: t('filters.sort.label'),
          options: [
            { id: 'name', label: t('filters.sort.name') },
            { id: 'updated', label: t('filters.sort.updated') },
            { id: 'created', label: t('filters.sort.created') },
          ],
          value: values.razeni,
          onChange: (id) => update({ razeni: id as ModelFilters['razeni'] }),
        }}
        resultCount={query.data ? t('list.count', { count: total }) : t('list.counting')}
        chips={chips}
        clearAll={{ label: t('filters.clearAll'), onClear: () => filters.clear() }}
      />

      {query.isError && !query.data ? (
        <Notification
          tone="danger"
          title={t('list.error')}
          action={
            <Button variant="secondary" onPress={() => void query.refetch()}>
              {t('common.retry')}
            </Button>
          }
        >
          {problemText(query.error)}
        </Notification>
      ) : query.isPending ? (
        <Skeleton label={t('list.loading')} rows={5} variant="row" />
      ) : elements.length === 0 ? (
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
                <Link className={links.primaryLink} to={hrefs.create(basePath)}>
                  {t('list.upload')}
                </Link>
              ) : undefined
            }
          />
        )
      ) : (
        <>
          <ul className={styles.rows} aria-busy={query.isFetching}>
            {elements.map((model) => (
              <ModelRow key={model.id} model={model} basePath={basePath} teacher={teacher} />
            ))}
          </ul>
          <div className={styles.pager}>
            <p className={styles.range}>{t('list.range', { from, to, total })}</p>
            {pageCount > 1 ? (
              <Pagination
                page={page}
                pageCount={pageCount}
                hrefForPage={pageHref}
                labels={{
                  navigation: t('list.pagination.label'),
                  previous: t('list.pagination.previous'),
                  next: t('list.pagination.next'),
                  page: (n) => t('list.pagination.page', { page: n }),
                }}
              />
            ) : null}
          </div>
        </>
      )}
    </Page>
  );
}

function ModelRow({ model, basePath, teacher }: { model: QuickModel; basePath: string; teacher: boolean }) {
  const { t } = useTranslation('models');
  const format = useFormat();
  const viewer = useViewer();
  const textures = (model.mainTexture ? 1 : 0) + (model.otherTextures?.length ?? 0);
  const name = model.name ?? t('common.unnamed');
  const id = model.id ?? '';
  return (
    <li className={styles.row}>
      <div className={styles.main}>
        <h2 className={styles.title}>
          <Link to={hrefs.detail(basePath, id)}>{name}</Link>
        </h2>
        {teacher ? (
          <StatusBadge
            tone={model.state === 'published' ? 'success' : 'neutral'}
            label={model.state === 'published' ? t('state.published') : t('state.draft')}
          />
        ) : null}
        <dl className={styles.meta}>
          <div>
            <dt>{t('list.meta.textures')}</dt>
            <dd>{format.number(textures)}</dd>
          </div>
          {model.creatorName ? (
            <div>
              <dt>{t('list.meta.author')}</dt>
              <dd>{model.creatorName}</dd>
            </div>
          ) : null}
          {model.updated ? (
            <div>
              <dt>{t('list.meta.updated')}</dt>
              <dd>{format.date(model.updated)}</dd>
            </div>
          ) : null}
        </dl>
      </div>
      {viewer.canManage(model) ? (
        <Link className={links.quietLink} to={hrefs.edit(basePath, id)} aria-label={t('list.editModel', { name })}>
          {t('list.edit')}
        </Link>
      ) : null}
    </li>
  );
}
