import { keepPreviousData } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { MAX_USER_QUERY, shortenQuery } from '@mish/api-client';
import { useSearchPeople, type KnownUser } from '@mish/api-client/users';
import { useFormat, useTranslation } from '@mish/i18n';
import { EmptyState } from '@mish/ui/empty-state';
import { EntityList, EntityRow } from '@mish/ui/entity-row';
import { FilterBar, SearchNotice, useSearchShortenedText } from '@mish/ui/filter-bar';
import { Notification, useRetryFocus } from '@mish/ui/notification';
import { Pagination } from '@mish/ui/pagination';
import { useRef } from 'react';
import actions from '../layout/actions.module.css';
import { ShellPage } from '../layout/ShellPage';
import { paths, personHref } from '../paths';
import styles from './People.module.css';

const SIZE = 20;
/** The API's own minimum (searchPeople). */
const MIN = 3;

/**
 * The admin's search for a person (#1061, AUTH-028): by part of the name or login, without diacritics. People with the
 * same name are told apart by login, roles and the last time they were in MISH. The text and page are in the address.
 */
export function PeoplePage() {
  const { t } = useTranslation(['people', 'shell']);
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const page = Math.max(1, Number(params.get('page')) || 1);
  // No search the API would refuse: a long text is cut after its last whole word, and the page says so.
  const { text: wanted, shortened } = shortenQuery(q, MAX_USER_QUERY);
  const shortenedText = useSearchShortenedText();
  const ready = [...wanted].length >= MIN;
  const people = useSearchPeople(
    { q: wanted, page: page - 1, size: SIZE },
    { query: { enabled: ready, retry: false, placeholderData: keepPreviousData } },
  );
  const data = ready ? people.data : undefined;
  const resultsRef = useRef<HTMLDivElement>(null);
  const retry = useRetryFocus(!people.isError && data !== undefined, people.isError, resultsRef);
  const address = (next: number) => {
    const search = new URLSearchParams({ q, ...(next > 1 ? { page: String(next) } : {}) });
    return `${paths.people}?${search.toString()}`;
  };
  return (
    <ShellPage title={t('people:search.title')}>
      <div className={styles.page}>
        <FilterBar
          label={t('people:search.label')}
          search={{
            label: t('people:search.field'),
            placeholder: t('people:search.placeholder'),
            value: q,
            debounceMs: 300,
            onChange: (value) => setParams(value ? { q: value } : {}, { replace: true }),
          }}
          failed={people.isError && !data}
          resultCount={
            !ready ? '' : data ? t('people:search.count', { count: data.total }) : t('people:search.counting')
          }
        />
        <SearchNotice message={shortened ? shortenedText(MAX_USER_QUERY) : null} />
        <div ref={resultsRef} tabIndex={-1} className={styles.section}>
          {!ready ? <p className={styles.text}>{t('people:search.short')}</p> : null}
          {ready && people.isError && !data ? (
            <Notification
              tone="danger"
              title={t('people:error.personTitle')}
              action={
                <button
                  type="button"
                  id={retry.retryId}
                  className={`${actions.button} ${actions.secondary}`}
                  onClick={(event) => retry.arm(event.currentTarget, people.refetch())}
                >
                  {t('people:error.retry')}
                </button>
              }
            >
              {t('people:error.text')}
            </Notification>
          ) : null}
          {data && data.total === 0 ? (
            <EmptyState
              kind="no-result"
              title={t('people:search.none.title')}
              description={t('people:search.none.text')}
            />
          ) : null}
          {data && data.elements.length > 0 ? (
            <EntityList aria-label={t('people:search.results')}>
              {data.elements.map((person) => (
                <PersonRow key={person.id} person={person} />
              ))}
            </EntityList>
          ) : null}
          {data && data.total > SIZE ? (
            <Pagination
              page={page}
              pageCount={Math.ceil(data.total / SIZE)}
              hrefForPage={address}
              labels={{
                navigation: t('people:search.pages'),
                previous: t('people:search.previous'),
                next: t('people:search.next'),
                page: (n) => t('people:search.page', { page: n }),
              }}
            />
          ) : null}
        </div>
      </div>
    </ShellPage>
  );
}

function PersonRow({ person }: { person: KnownUser }) {
  const { t } = useTranslation(['people', 'shell']);
  const format = useFormat();
  const login = person.login ?? t('people:noLogin');
  return (
    <EntityRow
      title={
        <a href={personHref(person.id)} aria-label={t('people:search.open', { name: person.name, login })}>
          {person.name}
        </a>
      }
      meta={[
        { label: t('people:login'), value: login },
        { label: t('people:roles'), value: person.roles.map((role) => t('shell:profile.role', { role })).join(', ') },
        { label: t('people:lastSeen'), value: format.dateTime(person.lastSeen) },
      ]}
    />
  );
}
