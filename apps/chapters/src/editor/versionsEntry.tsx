// CH-081: the editor's side of the page with the versions: its address, what stands in its place and the way back.
import { useEffect, useRef, useState, type ComponentProps, type RefObject } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { Chapter } from '@mish/api-client/chapters';
import { useTranslation } from '@mish/i18n';
import { LazySection, lazyRetry, Notification } from '@mish/ui/notification';
import { MAIN_CONTENT_ID } from '@mish/ui/page';
import { Skeleton } from '@mish/ui/skeleton';
import { hrefs } from '../routes';

// The page, with the conflict's differences in its chunk.
const VersionsPage = lazyRetry(() => import('./VersionsPage').then((module) => ({ default: module.VersionsPage })));

interface EntryState {
  /** The page was opened from the editor: Back leads there. */
  fromEditor?: boolean;
  studentPreview?: string;
}

/**
 * The page has an address of its own under the editor's (`/edit/versions`), while the editor stays mounted under it.
 * "Zpět k úpravám" is Back when the editor opened the page; after a load of the address itself there is nothing to go
 * back to, and the editor's address takes the entry.
 */
export function useVersionsEntry(basePath: string, chapterId: string | undefined, previewing: boolean) {
  const { t } = useTranslation('chapters');
  const location = useLocation();
  const navigate = useNavigate();
  const open = chapterId !== undefined && location.pathname.replace(/\/$/, '') === hrefs.versions(basePath, chapterId);
  const state = location.state as EntryState | null;
  // The latest of both: a restore may answer after the page was left, and its `close` must not step further back.
  const nowRef = useRef({ open, state });
  /** One press, one step: a second press may come before the entry is on the screen. */
  const movingRef = useRef(false);
  useEffect(() => {
    nowRef.current = { open, state };
  });
  useEffect(() => {
    movingRef.current = false;
  }, [open]);
  /** A restore is on its way: the editor under the page takes nothing that its new start would drop. */
  const [restoring, setRestoring] = useState(false);
  /** What the editor's screen shows. */
  const mode: 'versions' | 'preview' | 'edit' = open ? 'versions' : previewing ? 'preview' : 'edit';
  return {
    open,
    mode,
    restoring,
    setRestoring,
    title: (editing: boolean) =>
      open ? t('editor.history.title') : editing ? t('editor.title.edit') : t('editor.title.create'),
    show: () => {
      if (open || movingRef.current || chapterId === undefined) return;
      movingRef.current = true;
      // The preview's mark stays on its own entry.
      const { studentPreview: _, ...kept } = state ?? {};
      void navigate(hrefs.versions(basePath, chapterId), { state: { ...kept, fromEditor: true } });
    },
    close: () => {
      const now = nowRef.current;
      if (!now.open || movingRef.current) return;
      movingRef.current = true;
      if (now.state?.fromEditor) void navigate(-1);
      else void navigate(hrefs.edit(basePath, chapterId!), { replace: true, state: now.state });
    },
  };
}

/**
 * A notice of the editor (a refused or failed save, a chapter read again) that comes while the page covers the editor
 * leads back to it: it says what to mend there. `signals`: each truthy value that is new counts.
 */
export function useReturnForNotices(
  versions: { open: boolean; close: () => void },
  signals: readonly unknown[],
  forgetPlace: () => void,
  notices: readonly RefObject<HTMLElement | null>[],
) {
  // Empty at first: an editor started again under the page says so by its first values.
  const seenRef = useRef<readonly unknown[]>([]);
  const focusRef = useRef(false);
  useEffect(() => {
    const news = signals.some((signal, i) => Boolean(signal) && signal !== seenRef.current[i]);
    seenRef.current = signals;
    if (news && versions.open) {
      forgetPlace();
      focusRef.current = true;
      versions.close();
    }
  });
  useEffect(() => {
    if (versions.open || !focusRef.current) return;
    focusRef.current = false;
    // Two frames: after the shell's own move of the focus for the step back.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => notices.find((notice) => notice.current)?.current!.focus()),
    );
  });
}

/** The page over the editor; after it was left, a restore still on its way is said at the editor. */
export function VersionsSlot({
  versions,
  chapter,
  ...props
}: Omit<ComponentProps<typeof VersionsPage>, 'chapter' | 'chapterId' | 'onPending'> & {
  versions: { open: boolean; restoring: boolean; setRestoring: (restoring: boolean) => void };
  chapter: Chapter | undefined;
}) {
  const { t } = useTranslation('chapters');
  if (!versions.open)
    return versions.restoring ? <Notification tone="info" title={t('editor.history.restoring')} /> : null;
  if (!chapter?.id) return null;
  return (
    <LazySection name={t('editor.history.title')} fallback={<Skeleton label={t('editor.history.loading')} rows={4} />}>
      <VersionsPage {...props} onPending={versions.setRestoring} chapter={chapter} chapterId={chapter.id} />
    </LazySection>
  );
}

/**
 * The keyboard goes back to the button that led away from the editor, when the editor started again (an import, a
 * restore). After a restore the new editor may still be under the page being left: its button is not there yet.
 */
export function useOpenerReturn(
  openerRef: RefObject<string | undefined> | undefined,
  covered: boolean,
  onReturn: (place: { to: string }) => void,
) {
  useEffect(() => {
    const to = openerRef?.current;
    if (!to || covered) return;
    openerRef.current = undefined;
    // Not from something in use: an import finished in the background may start the editor again at any time.
    const at = document.activeElement;
    if (at === document.body || at?.id === MAIN_CONTENT_ID) onReturn({ to });
  }, [openerRef, covered, onReturn]);
}
