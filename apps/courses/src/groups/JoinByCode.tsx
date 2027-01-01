import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { isApiError, useAction } from '@mish/api-client';
import { joinGroup, type GroupJoinResult } from '@mish/api-client/courses';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Dialog } from '@mish/ui/dialog';
import { Notification } from '@mish/ui/notification';
import { TextField } from '@mish/ui/text-field';
import { reloadCourseLists } from '../common/copies';
import { useProblemText } from '../common/problem';
import { unanswered } from '../common/unanswered';
import { hrefs } from '../routes';
import styles from './groups.module.css';

/**
 * "Zapsat se kódem" (R62, student and teacher alike), a dialog over the list of courses (#863). The code the teacher
 * gave is sent as typed (the server ignores case, spaces and hyphens). Wrong, off, expired: one text that tells nothing about the group
 * (JOIN_CODE_INVALID); after 10 failures an hour the server answers 429, shown with its own wait (TOO_MANY_ATTEMPTS),
 * from a minute up in whole minutes.
 * Joining gives membership only: what the group may read is the teacher's grant. The result says whose group it is and
 * links what that grant opened (#1057, CRS-047).
 */
export default function JoinDialog({ basePath, onClose }: { basePath: string; onClose: () => void }) {
  const { t } = useTranslation('groups');
  const problemText = useProblemText();
  const queryClient = useQueryClient();
  /** The submit button stands among the dialog's buttons, outside its form. */
  const formId = useId();
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  /** #679: no answer, or nothing sent: not a fault of the code, so the field is not marked. */
  const [unsure, setUnsure] = useState('');
  const joining = useAction();
  const [joined, setJoined] = useState<GroupJoinResult | null>(null);
  // The form is replaced by the result: the keyboard goes to it, so it is read and the next action is one Tab away.
  const resultRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (joined) resultRef.current?.focus();
  }, [joined]);

  /** The text of a failed join. The catalogue's TOO_MANY_ATTEMPTS counts seconds; a longer wait is told in minutes. */
  const failureText = (failure: unknown) => {
    const wait =
      isApiError(failure) && failure.code === 'TOO_MANY_ATTEMPTS' ? Number(failure.params?.['retryAfterSeconds']) : 0;
    return wait >= 60 ? t('join.waitMinutes', { minutes: Math.ceil(wait / 60) }) : problemText(failure);
  };

  const submit = async () => {
    setError('');
    setUnsure('');
    if (!code.trim()) return setError(t('join.required'));
    // Offline before anything is sent: nothing reaches the server.
    if (!navigator.onLine) return setUnsure(t('left.offline'));
    void joining.run(send);
  };

  const send = async () => {
    try {
      setJoined(await joinGroup({ code: code.trim() }));
      setCode('');
      // The list behind the dialog may now hold courses of that group.
      void reloadCourseLists(queryClient);
    } catch (failure) {
      // Sent again, a join that happened is answered as the first one (the server: already a member).
      if (unanswered(failure)) setUnsure(t('join.unknown'));
      else setError(failureText(failure));
    }
  };

  return (
    <Dialog
      isOpen
      // Nothing closes it while the code is on its way; a typed code is dropped without asking.
      onOpenChange={(open) => !open && !joining.isRunning() && onClose()}
      title={t('join.title')}
      closeLabel={t('join.close')}
      actions={() =>
        joined ? (
          <>
            <Button variant="secondary" onPress={() => setJoined(null)}>
              {t('join.another')}
            </Button>
            <Button onPress={onClose}>{t('join.toCourses')}</Button>
          </>
        ) : (
          <Button type="submit" form={formId} isPending={joining.pending !== null} pendingLabel={t('join.pending')}>
            {t('join.submit')}
          </Button>
        )
      }
    >
      {joined ? (
        <div ref={resultRef} tabIndex={-1}>
          <Notification tone="success" title={t('join.done', { name: joined.name })}>
            {joined.ownerName ? t('join.teacher', { name: joined.ownerName }) : null}
          </Notification>
          <Opened joined={joined} basePath={basePath} />
        </div>
      ) : (
        <form
          id={formId}
          className={styles.form}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <p className={styles.intro}>{t('join.intro')}</p>
          <TextField
            label={t('join.label')}
            description={t('join.help')}
            value={code}
            onChange={setCode}
            isRequired
            maxLength={32}
            autoFocus
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck="false"
            className={styles.codeField ?? ''}
            {...(error ? { errorMessage: error, isInvalid: true } : {})}
          />
          {unsure ? (
            <p role="alert" className={styles.error}>
              {unsure}
            </p>
          ) : null}
        </form>
      )}
    </Dialog>
  );
}

/** The chapters remote's base path (apps/shell/src/remotes.ts): the courses remote links to it by path. */
const CHAPTERS = '/chapters';

/** What the group opened to the student (CRS-047): each a link; nothing yet is said calmly. */
function Opened({ joined, basePath }: { joined: GroupJoinResult; basePath: string }) {
  const { t } = useTranslation('groups');
  // The join stands, but the server could not read what it opened: where to look, not "nothing".
  if (joined.chapters === null || joined.courses === null)
    return <p className={styles.openedLead}>{t('join.notRead')}</p>;
  const lists = [
    {
      title: t('join.chapters'),
      links: (joined.chapters ?? []).map((c) => ({ ...c, to: `${CHAPTERS}/${encodeURIComponent(c.id)}` })),
    },
    {
      title: t('join.courses'),
      links: (joined.courses ?? []).map((c) => ({ ...c, to: hrefs.detail(basePath, c.id) })),
    },
  ].filter((list) => list.links.length > 0);
  if (lists.length === 0) return <p className={styles.openedLead}>{t('join.nothing')}</p>;
  return (
    <>
      <p className={styles.openedLead}>{t('join.opened')}</p>
      {lists.map((list) => (
        <Fragment key={list.title}>
          <h3 className={styles.openedTitle}>{list.title}</h3>
          <ul className={styles.opened}>
            {list.links.map((link) => (
              <li key={link.id}>
                <Link to={link.to}>{link.name}</Link>
              </li>
            ))}
          </ul>
        </Fragment>
      ))}
    </>
  );
}
