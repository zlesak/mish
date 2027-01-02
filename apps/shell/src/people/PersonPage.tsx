import { useParams } from 'react-router';
import { isApiError } from '@mish/api-client';
import { useGetPerson } from '@mish/api-client/users';
import { useFormat, useTranslation } from '@mish/i18n';
import { EmptyState } from '@mish/ui/empty-state';
import { Notification, useRetryFocus } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { useRef } from 'react';
import { ButtonLink } from '../dashboard/Block';
import actions from '../layout/actions.module.css';
import { ShellPage } from '../layout/ShellPage';
import { docsHref, paths } from '../paths';
import { Belongings } from './Belongings';
import { PersonAccess } from './PersonAccess';
import styles from './People.module.css';

/**
 * One person for the admin (#1061, AUTH-028): name, login, roles and the last time in MISH, then what they own and the
 * groups they are in, each item with a link to where its owner is changed, and before that what they can open and why.
 * Opening it is audited (AUD-013, AUD-014). No e-mail,
 * learning records or results.
 */
export function PersonPage() {
  const { personId = '' } = useParams();
  // Another person is another page: nothing of the one before stays (how many were shown).
  return <Person key={personId} id={personId} />;
}

function Person({ id }: { id: string }) {
  const { t } = useTranslation(['people', 'shell']);
  const format = useFormat();
  // Each opening is one record in the audit: not again whenever the window is focused or the network comes back.
  const person = useGetPerson(id, {
    query: { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false },
  });
  const headingRef = useRef<HTMLDivElement>(null);
  const retry = useRetryFocus(person.data !== undefined, person.isError, headingRef);
  const unknown = isApiError(person.error) && person.error.status === 404;
  const back = (
    <p className={styles.links}>
      <ButtonLink href={paths.people}>{t('people:person.back')}</ButtonLink>
      <ButtonLink href={docsHref('teacher-leaving')}>{t('people:person.guide')}</ButtonLink>
    </p>
  );
  // A later answer that the person is gone leaves nothing of the earlier one.
  const data = unknown ? undefined : person.data;
  return (
    <ShellPage title={data?.name ?? (unknown ? t('people:person.unknown.title') : t('people:person.title'))}>
      <div ref={headingRef} tabIndex={-1} className={styles.page}>
        {back}
        {unknown ? (
          <EmptyState
            kind="no-result"
            title={t('people:person.unknown.title')}
            description={t('people:person.unknown.text')}
          />
        ) : !data && person.isError ? (
          <Notification
            tone="danger"
            title={t('people:error.personTitle')}
            action={
              <button
                type="button"
                id={retry.retryId}
                className={`${actions.button} ${actions.secondary}`}
                onClick={(event) => retry.arm(event.currentTarget, person.refetch())}
              >
                {t('people:error.retry')}
              </button>
            }
          >
            {t('people:error.text')}
          </Notification>
        ) : !data ? (
          <Skeleton label={t('people:person.loading')} rows={3} />
        ) : (
          <>
            <dl className={styles.facts}>
              <div>
                <dt>{t('people:login')}</dt>
                <dd>{data.login ?? t('people:noLogin')}</dd>
              </div>
              <div>
                <dt>{t('people:roles')}</dt>
                <dd>{data.roles.map((role) => t('shell:profile.role', { role })).join(', ')}</dd>
              </div>
              <div>
                <dt>{t('people:lastSeen')}</dt>
                <dd>
                  {format.dateTime(data.lastSeen)}. {t('people:person.lastSeenHint')}
                </dd>
              </div>
            </dl>
            <p className={styles.text}>{t('people:person.handover')}</p>
            <PersonAccess personId={data.id} />
            <Belongings personId={data.id} />
          </>
        )}
      </div>
    </ShellPage>
  );
}
