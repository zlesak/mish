import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { isApiError } from '@mish/api-client';
import {
  deleteGroup,
  getGetGroupQueryKey,
  getGroup,
  updateGroup,
  useGetGroup,
  type Group,
} from '@mish/api-client/courses';
import { useTranslation } from '@mish/i18n';
import { useIsOpen } from '@mish/ui/leave-guard';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { Notification, usePageRetryFocus } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { TextField } from '@mish/ui/text-field';
import { showToast } from '@mish/ui/toast';
import { LazyDialog } from '../common/LazyDialog';
import { useProblemText } from '../common/problem';
import { SignedIn } from '../common/SignedIn';
import { unanswered } from '../common/unanswered';
import { hrefs } from '../routes';
import { JoinCodeSection } from './JoinCodeSection';
import { MembersSection } from './MembersSection';
import links from '../common/links.module.css';
import styles from './groups.module.css';

/** A group that is not there for this teacher: unknown, deleted, or another teacher's (404, CRS-019), or malformed. */
const isMissing = (error: unknown) => isApiError(error) && [400, 403, 404].includes(error.status);

/** `/courses/groups/:groupId`: name, members and the join code of one group (V11-8, #120). */
export function GroupDetailPage(props: RemoteAppProps) {
  const { t } = useTranslation('groups');
  return (
    <SignedIn Page={props.Page} title={t('detail.title')}>
      <Loader {...props} />
    </SignedIn>
  );
}

function Loader(props: RemoteAppProps) {
  const { Page, basePath } = props;
  const { t } = useTranslation('groups');
  const problemText = useProblemText();
  const { groupId = '' } = useParams();
  const query = useGetGroup(groupId);
  // #443: after a pressed "Zkusit znovu" that brought the data, the keyboard goes to the page's h1 (one that failed
  // again: to the new button), not to <body>.
  const retryFocus = usePageRetryFocus(query.isSuccess, query.isError);

  if (query.isPending)
    return (
      <Page title={t('detail.title')}>
        <Skeleton label={t('detail.loading')} rows={5} />
      </Page>
    );
  if (query.isError) {
    const missing = isMissing(query.error);
    return (
      <Page title={t('detail.errorTitle')}>
        <div className={styles.page}>
          <p>{missing ? t('detail.missing') : problemText(query.error)}</p>
          <div className={styles.actions}>
            <Link className={links.primaryLink} to={hrefs.groups(basePath)}>
              {t('detail.backToList')}
            </Link>
            {missing ? null : (
              <Button
                variant="secondary"
                id={retryFocus.retryId}
                onPress={(event) => retryFocus.arm(event.target, query.refetch())}
              >
                {t('detail.retry')}
              </Button>
            )}
          </div>
        </div>
      </Page>
    );
  }
  // Keyed: another group gets its own form, and a request of this one does not move its reader (#584).
  return <Detail key={query.data.id} {...props} group={query.data} />;
}

function Detail({ Page, basePath, group }: RemoteAppProps & { group: Group }) {
  const { t } = useTranslation('groups');
  const problemText = useProblemText();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // #584: a request can outlive the page. Its end then moves nobody, and a message with the group's name says it.
  const isOpen = useIsOpen();
  const groupId = group.id ?? '';
  // A group synchronised from Moodle (#121) is not changed by hand: the API says 409 GROUP_SYNCED; nothing is offered.
  const manual = group.source !== 'moodle';
  const [name, setName] = useState(group.name ?? '');
  const [description, setDescription] = useState(group.description ?? '');
  const [nameError, setNameError] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const reload = () => queryClient.invalidateQueries({ queryKey: getGetGroupQueryKey(groupId) });

  const save = async () => {
    const trimmed = name.trim();
    setNameError('');
    setFailure('');
    if (!trimmed) return setNameError(t('detail.edit.required'));
    setBusy(true);
    try {
      await updateGroup(groupId, {
        name: trimmed,
        description: description.trim() || null,
        version: group.version ?? 1,
      });
      showToast({ tone: 'success', title: t('detail.edit.done'), ...(isOpen() ? null : { description: trimmed }) });
      await reload();
    } catch (error) {
      if (!isOpen()) {
        const title = unanswered(error)
          ? t('left.saveUnknown')
          : isApiError(error) && error.code === 'VERSION_CONFLICT'
            ? t('left.saveConflict')
            : t('left.notSaved');
        showToast({ tone: 'warning', title, description: trimmed });
      } else if (isApiError(error) && error.code === 'VERSION_CONFLICT') {
        setFailure(t('detail.edit.conflict'));
        // The fields show what the other editor saved (and the new version is the one a re-save sends), so saving again
        // cannot silently overwrite their change.
        try {
          const fresh = await getGroup(groupId);
          setName(fresh.name ?? '');
          setDescription(fresh.description ?? '');
        } catch (reloadFailure) {
          // The reload below shows the failure state; the old fields stay until then.
          console.warn('[groups] the group could not be read again after a version conflict', reloadFailure);
        }
        await reload();
      } else setFailure(problemText(error));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setDeleteError('');
    try {
      await deleteGroup(groupId);
      const named = isOpen() ? null : { description: group.name ?? '' };
      showToast({ tone: 'success', title: t('detail.delete.done'), ...named });
      await queryClient.invalidateQueries({ queryKey: ['/api/groups'] });
      if (isOpen()) void navigate(hrefs.groups(basePath));
    } catch (error) {
      if (!isOpen()) {
        const title = unanswered(error) ? t('left.deleteUnknown') : t('left.notDeleted');
        showToast({ tone: 'warning', title, description: group.name ?? '' });
      }
      setDeleteError(problemText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title={group.name || t('detail.title')}>
      <div className={styles.page}>
        {manual ? null : <Notification tone="info" title={t('detail.synced')} />}

        {manual ? (
          <section className={styles.card} aria-labelledby="group-edit">
            <h2 id="group-edit" className={styles.cardTitle}>
              {t('detail.edit.title')}
            </h2>
            <form
              className={styles.form}
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <TextField
                label={t('detail.edit.name')}
                value={name}
                onChange={setName}
                isRequired
                maxLength={200}
                {...(nameError ? { errorMessage: nameError, isInvalid: true } : {})}
              />
              <TextField
                label={t('detail.edit.description')}
                value={description}
                onChange={setDescription}
                maxLength={2000}
              />
              {failure ? (
                <p role="alert" className={styles.error}>
                  {failure}
                </p>
              ) : null}
              <div className={styles.actions}>
                <Button type="submit" isPending={busy && !deleting} pendingLabel={t('detail.edit.pending')}>
                  {t('detail.edit.submit')}
                </Button>
                <Button
                  variant="secondary"
                  onPress={() => {
                    setDeleteError('');
                    setDeleting(true);
                  }}
                >
                  {t('detail.delete.button')}
                </Button>
              </div>
            </form>
          </section>
        ) : null}

        <MembersSection group={group} manual={manual} onChanged={reload} />
        {manual ? <JoinCodeSection group={group} onChanged={reload} /> : null}

        <p className={styles.back}>
          <Link className={links.quietLink} to={hrefs.groups(basePath)}>
            {t('detail.backToList')}
          </Link>
        </p>
      </div>

      <LazyDialog
        isOpen={deleting}
        onOpenChange={(open) => !open && setDeleting(false)}
        role="alertdialog"
        title={t('detail.delete.title')}
        closeLabel={t('detail.delete.close')}
        actions={() => (
          <>
            <Button variant="secondary" onPress={() => setDeleting(false)}>
              {t('detail.delete.cancel')}
            </Button>
            <Button
              isPending={busy && deleting}
              pendingLabel={t('detail.delete.pending')}
              onPress={() => void remove()}
            >
              {t('detail.delete.confirm')}
            </Button>
          </>
        )}
      >
        <p>{t('detail.delete.text', { name: group.name ?? '' })}</p>
        {deleteError ? <p role="alert">{deleteError}</p> : null}
      </LazyDialog>
    </Page>
  );
}
