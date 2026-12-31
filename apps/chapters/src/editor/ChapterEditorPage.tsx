import { useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { editorQuery, editorQueryKey, isApiError } from '@mish/api-client';
import { getGetChapterQueryKey, useGetChapter } from '@mish/api-client/chapters';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { useCreatedForm } from '@mish/ui/leave-guard';
import { usePageRetryFocus } from '@mish/ui/notification';
import { failureKind, StatePage } from '@mish/remote-kit/state-page';
import { Skeleton } from '@mish/ui/skeleton';
import { UnavailablePage } from '@mish/remote-kit/unavailable-page';
import { linkButtonClass } from '@mish/ui/link-button';
import { useProblemText } from '../common/problem';
import type { PublishChoice } from '../access/publish-choice';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import { ChapterEditor } from './ChapterEditor';

/**
 * `/chapters/new` (teacher, guarded in App): a new chapter, saved as a draft or published (#25).
 * `/chapters/:chapterId/edit` (teacher, guarded in App; only the owner or an admin may save, D1). One page for both, so
 * that the form which creates a chapter can go on under its edit address.
 */
export function ChapterEditorPage(props: RemoteAppProps) {
  const { t } = useTranslation('chapters');
  const { Page, basePath } = props;
  const viewer = useViewer();
  const problemText = useProblemText();
  const id = useParams().chapterId;
  const chapterId = id ?? '';
  const publishChoice = (useLocation().state as { publishChoice?: PublishChoice | null } | null)?.publishChoice ?? null;
  // A chapter this form has just created is not read: the form has it.
  const form = useCreatedForm(id);
  const query = useGetChapter(chapterId, {
    query: { ...editorQuery(editorQueryKey(getGetChapterQueryKey(chapterId))), enabled: id !== undefined && !form.own },
  });
  // The version "Načíst aktuální verzi" read: the editor it starts says so and takes the focus.
  const [reloadedVersion, setReloadedVersion] = useState<number>();
  const openerRef = useRef<string>(undefined);
  // #443: after a pressed "Zkusit znovu" that brought the data, the keyboard goes to the page's h1 (one that failed
  // again: to the new button), not to <body>.
  const retryFocus = usePageRetryFocus(query.data !== undefined, query.isError && query.data === undefined);
  const chapter = query.data;
  if (form.own && chapter) form.release();
  const reload = () =>
    query.refetch().then((result) => {
      if (result.isSuccess) setReloadedVersion(result.data.version);
      return result.isSuccess;
    });
  if (id === undefined || (form.own && !chapter))
    return <ChapterEditor key={form.key} {...props} onCreated={form.setCreated} reload={reload} />;
  // Only without the chapter: a later read that fails never takes the form and its typed text away.
  if (!chapter && query.isError && isApiError(query.error) && [400, 403, 404, 410].includes(query.error.status))
    return (
      <UnavailablePage
        Page={Page}
        error={query.error}
        focusHeading
        classes={{ primary: linkButtonClass('primary'), secondary: linkButtonClass('secondary') }}
        back={[{ to: hrefs.list(basePath), label: t('reader.backToList') }]}
      />
    );
  if (!chapter && query.isError)
    return (
      <StatePage
        Page={Page}
        kind={failureKind(query.error)}
        title={t('editor.error')}
        text={problemText(query.error)}
        alert
        actions={
          <Button id={retryFocus.retryId} onPress={(event) => retryFocus.arm(event.target, query.refetch())}>
            {t('common.retry')}
          </Button>
        }
        error={query.error}
      />
    );
  if (!chapter)
    return (
      <Page title={t('editor.title.edit')}>
        <Skeleton label={t('editor.loading')} rows={6} />
      </Page>
    );
  if (!viewer.canEdit(chapter))
    return (
      <StatePage
        Page={Page}
        kind="forbidden"
        title={t('editor.notOwner.title')}
        focusHeading
        text={t('editor.notOwner.text')}
        actions={
          <Link className={linkButtonClass('primary')} to={hrefs.detail(basePath, chapterId)}>
            {t('editor.notOwner.back')}
          </Link>
        }
      />
    );
  // A new version (after a conflict reload or a save) starts the editor again from the server's data.
  return (
    <ChapterEditor
      key={`${chapter.id}-${chapter.version}`}
      {...props}
      chapter={chapter}
      choice={publishChoice}
      reloaded={reloadedVersion !== undefined && reloadedVersion === chapter.version}
      onCreated={form.setCreated}
      reload={reload}
      openerRef={openerRef}
    />
  );
}
