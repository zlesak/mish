import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { isApiError } from '@mish/api-client';
import { joinGroup, type GroupJoinResult } from '@mish/api-client/courses';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { TextField } from '@mish/ui/text-field';
import { useProblemText } from '../common/problem';
import { SignedIn } from '../common/SignedIn';
import { unanswered } from '../common/unanswered';
import { hrefs } from '../routes';
import links from '../common/links.module.css';
import styles from './groups.module.css';

/**
 * `/courses/join`: "Zapsat se kódem" (R62, student and teacher alike). The code the teacher gave is sent as typed (the
 * server ignores case, spaces and hyphens). Wrong, off, expired: one text that tells nothing about the group
 * (JOIN_CODE_INVALID); after 10 failures an hour the server answers 429, shown with its own wait (TOO_MANY_ATTEMPTS),
 * from a minute up in whole minutes.
 * Joining gives membership only: what the group may read is the teacher's grant.
 */
export function JoinPage(props: RemoteAppProps) {
  const { t } = useTranslation('groups');
  return (
    <SignedIn Page={props.Page} title={t('join.title')}>
      <Join {...props} />
    </SignedIn>
  );
}

function Join({ Page, basePath }: RemoteAppProps) {
  const { t } = useTranslation('groups');
  const problemText = useProblemText();
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  /** #679: no answer, or nothing sent: not a fault of the code, so the field is not marked. */
  const [unsure, setUnsure] = useState('');
  const [busy, setBusy] = useState(false);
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
    setBusy(true);
    try {
      setJoined(await joinGroup({ code: code.trim() }));
      setCode('');
    } catch (failure) {
      // Sent again, a join that happened is answered as the first one (the server: already a member).
      if (unanswered(failure)) setUnsure(t('join.unknown'));
      else setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title={t('join.title')} centered>
      <div className={`${styles.page} ${styles.join}`}>
        {joined ? (
          <div ref={resultRef} tabIndex={-1} className={styles.page}>
            <Notification tone="success" title={t('join.done', { name: joined.name })}>
              {t('join.doneText')}
            </Notification>
            <div className={styles.actions}>
              <Link className={links.primaryLink} to={hrefs.list(basePath)}>
                {t('join.toCourses')}
              </Link>
              <Button variant="secondary" onPress={() => setJoined(null)}>
                {t('join.another')}
              </Button>
            </div>
          </div>
        ) : (
          <form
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
            <div>
              <Button type="submit" isPending={busy} pendingLabel={t('join.pending')}>
                {t('join.submit')}
              </Button>
            </div>
          </form>
        )}
        <p className={styles.back}>
          <Link className={links.quietLink} to={hrefs.list(basePath)}>
            {t('list.back')}
          </Link>
        </p>
      </div>
    </Page>
  );
}
