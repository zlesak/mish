import { type Chapter, type ChapterAccessGrant } from '@mish/api-client/chapters';
import { internalLinks, targetKey, type ChapterContent } from '@mish/content';
import { useTranslation } from '@mish/i18n';
import { Notification } from '@mish/ui/notification';
import { linkReaders, useRestrictedTargets } from '../access/link-reach';
import { hasUnjudgedTargets, useTargetStates } from '../editor/useLinkTargets';

/** CH-070, beside the chapter's access: the links of its text that the readers may not open. */
export function LinkReachNote({ chapter, grants }: { chapter: Chapter; grants: readonly ChapterAccessGrant[] }) {
  const { t } = useTranslation('access');
  // The stored content of a chapter passed the schema on save.
  const content = (chapter.content ?? null) as ChapterContent | null;
  const { draft } = useTargetStates(content);
  const { restricted } = useRestrictedTargets(content, linkReaders(grants), chapter.id);
  const links = content ? internalLinks(content) : [];
  const named = (keys: ReadonlySet<string>) =>
    [...new Set(links.filter((l) => keys.has(targetKey(l))).map((l) => t('links.quoted', { text: l.text })))].join(
      ', ',
    );
  const [drafts, closed] = [named(draft), named(restricted)];
  const unjudged = hasUnjudgedTargets(content);
  if (!drafts && !closed && !unjudged) return null;
  return (
    <Notification tone="warning" title={t('links.title')}>
      {drafts ? <p>{t('links.draft', { links: drafts })}</p> : null}
      {closed ? <p>{t('links.restricted', { links: closed })}</p> : null}
      {unjudged ? <p>{t('links.unjudged')}</p> : null}
    </Notification>
  );
}
