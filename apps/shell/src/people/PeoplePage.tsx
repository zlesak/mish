import { keepPreviousData } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { searchWords } from '@mish/content';
import { MAX_USER_QUERY, shortenQuery } from '@mish/api-client';
import { useSearchPeople, type PersonSummary } from '@mish/api-client/users';
import { useTranslation } from '@mish/i18n';
import { ListingBody } from '@mish/remote-kit/listing-body';
import { pageOf } from '@mish/remote-kit/listing';
import { EmptyState } from '@mish/ui/empty-state';
import { EntityList, EntityRow } from '@mish/ui/entity-row';
import { FilterBar, SearchNotice, useSearchShortenedText } from '@mish/ui/filter-bar';
import { ShellPage } from '../layout/ShellPage';
import { paths, personHref } from '../paths';
import styles from './People.module.css';

const SIZE = 20;
/** The API's own minimum (searchPeople). */
const MIN = 3;

/**
 * The admin's search for a person (#1061, AUTH-028): by part of the name or login, without diacritics. People with the
 * same name are told apart by login and roles. The text and page are in the address.
 */
export function PeoplePage() {
  const { t } = useTranslation(['people', 'shell']);
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const page = pageOf({ page: params.get('page') ?? '' });
  // No search the API would refuse: a long text is cut after its last whole word, and the page says so.
  const { text: wanted, shortened } = shortenQuery(q, MAX_USER_QUERY);
  const shortenedText = useSearchShortenedText();
  // As the API counts it: different words without the spaces.
  const ready = [...[...new Set(searchWords(wanted))].join('')].length >= MIN;
  const people = useSearchPeople(
    { q: wanted, page: page - 1, size: SIZE },
    { query: { enabled: ready, retry: false, placeholderData: keepPreviousData } },
  );
  const data = ready ? people.data : undefined;
  const clear = () => setParams({}, { replace: true });
  const address = (next: number) => {
    const search = new URLSearchParams({ q, ...(next > 1 ? { page: String(next) } : {}) });
    return `${paths.people}?${search.toString()}`;
  };
  return (
    <ShellPage title={t('people:search.title')}>
      <div className={styles.page}>
        <FilterBar
          label={t('people:list.filters.label')}
          search={{
            label: t('people:list.search'),
            placeholder: t('people:list.placeholder'),
            value: q,
            debounceMs: 300,
            onChange: (value) => setParams(value ? { q: value } : {}, { replace: true }),
          }}
          failed={people.isError && !data}
          resultCount={!ready ? '' : data ? t('people:list.count', { count: data.total }) : t('people:list.counting')}
          chips={
            q
              ? [
                  {
                    id: 'q',
                    label: t('people:list.filters.chip.search', { text: q }),
                    removeLabel: t('people:list.filters.remove', {
                      label: t('people:list.filters.chip.search', { text: q }),
                    }),
                    onRemove: clear,
                  },
                ]
              : []
          }
          clearAll={{ label: t('people:list.filters.clearAll'), onClear: clear }}
        />
        <SearchNotice message={shortened ? shortenedText(MAX_USER_QUERY) : null} />
        <div className={styles.section}>
          <ListingBody
            query={people}
            page={page}
            pageSize={SIZE}
            pageHref={address}
            // Nothing is asked below the API's shortest search.
            instead={
              ready ? undefined : (
                <p className={styles.text}>
                  {[...wanted].length < MIN ? t('people:list.short') : t('people:list.repeated')}
                </p>
              )
            }
            error={{
              title: t('people:error.searchTitle'),
              retry: t('people:error.retry'),
              message: () => t('people:error.text'),
            }}
            loading={{ label: t('people:list.counting'), rows: 5, variant: 'row' }}
            pastEnd={{
              title: t('people:list.pastEnd.title'),
              text: t('people:list.pastEnd.text'),
              link: (last) => t('people:list.pastEnd.link', { page: last }),
            }}
            empty={
              <EmptyState
                kind="no-match"
                title={t('people:list.noMatch.title')}
                description={t('people:list.noMatch.text')}
              />
            }
            range={(range) => t('people:list.range', range)}
            pagination={{
              navigation: t('people:list.pagination.navigation'),
              previous: t('people:list.pagination.previous'),
              next: t('people:list.pagination.next'),
              page: (n) => t('people:list.pagination.page', { page: n }),
            }}
          >
            <EntityList aria-label={t('people:list.results')}>
              {data?.elements.map((person) => (
                <PersonRow key={person.id} person={person} />
              ))}
            </EntityList>
          </ListingBody>
        </div>
      </div>
    </ShellPage>
  );
}

function PersonRow({ person }: { person: PersonSummary }) {
  const { t } = useTranslation(['people', 'shell']);
  const login = person.login ?? t('people:noLogin');
  return (
    <EntityRow
      title={
        <a href={personHref(person.id)} aria-label={t('people:list.open', { name: person.name, login })}>
          {person.name}
        </a>
      }
      meta={[
        { label: t('people:login'), value: login },
        { label: t('people:roles'), value: person.roles.map((role) => t('shell:profile.role', { role })).join(', ') },
      ]}
    />
  );
}
