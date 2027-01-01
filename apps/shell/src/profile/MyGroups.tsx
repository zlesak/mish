import { useId, useRef, type ReactNode } from 'react';
import { useListMyGroups } from '@mish/api-client/courses';
import { useTranslation } from '@mish/i18n';
import { EntityList, EntityRow } from '@mish/ui/entity-row';
import { Notification, useRetryFocus } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { ButtonLink } from '../dashboard/Block';
import actions from '../layout/actions.module.css';
import { links } from '../dashboard/links';
import styles from './MyStudy.module.css';

/**
 * "Moje skupiny" in a student's profile (#1057, CRS-046): the groups they are in, each with its teacher. A member cannot
 * leave by themselves (only the group's owner removes members), so the section says whom to ask.
 */
export default function MyGroups() {
  const { t } = useTranslation('profile');
  const headingId = useId();
  const q = useListMyGroups({ query: { retry: false } });
  const headingRef = useRef<HTMLHeadingElement>(null);
  const retryFocus = useRetryFocus(!q.isError && q.data !== undefined, q.isError, headingRef);
  const join = (
    <div>
      <ButtonLink href={links.joinCourse}>{t('groups.join')}</ButtonLink>
    </div>
  );
  let body: ReactNode;
  if (q.isError)
    body = (
      <Notification
        tone="danger"
        title={t('groups.error.title')}
        action={
          <button
            type="button"
            className={`${actions.button} ${actions.secondary}`}
            id={retryFocus.retryId}
            onClick={(event) => retryFocus.arm(event.currentTarget, q.refetch())}
          >
            {t('groups.error.retry')}
          </button>
        }
      >
        {t('groups.error.text')}
      </Notification>
    );
  else if (q.data === undefined)
    body = (
      <div data-profile-waiting={q.errorUpdateCount === 0 || undefined}>
        <Skeleton label={t('groups.loading')} rows={2} />
      </div>
    );
  else if (q.data.elements.length === 0)
    body = (
      <>
        <p className={styles.lead}>{t('groups.empty')}</p>
        {join}
      </>
    );
  else
    body = (
      <>
        <EntityList aria-label={t('groups.list')}>
          {q.data.elements.map((group) => (
            <EntityRow
              key={group.id}
              titleLevel={3}
              title={group.name}
              description={
                group.ownerName ? t('groups.teacher', { name: group.ownerName }) : t('groups.unknownTeacher')
              }
              meta={[]}
            />
          ))}
        </EntityList>
        <p className={styles.lead}>{t('groups.leave')}</p>
        {join}
      </>
    );
  return (
    <section className={styles.panel} aria-labelledby={headingId}>
      <h2 id={headingId} ref={headingRef} tabIndex={-1}>
        {t('groups.title')}
      </h2>
      {body}
    </section>
  );
}
