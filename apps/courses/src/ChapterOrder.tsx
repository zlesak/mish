import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { LazyDialog } from '@mish/ui/notification';
import { StatusBadge } from '@mish/ui/status-badge';
import { ChapterTimeline, type TimelineStep } from './ChapterTimeline';
import { move, reachBadge, type EditorChapter, type Seen } from './order';
import styles from './courses.module.css';

const moveId = (chapterId: string, direction: 'up' | 'down') => `course-move-${direction}-${chapterId}`;
const removeId = (chapterId: string) => `course-remove-${chapterId}`;
/** The editor's "Přidat kapitolu" button: where the keyboard goes once the last chapter is removed. */
export const ADD_CHAPTER_ID = 'course-chapter-add';

/**
 * WebKit sends no `pointerdown` for the first press after a drag, and React Aria's buttons begin a press with it: that
 * press did nothing. Its `mousedown` does come, so the missing event is made from it, for the pointer that started the
 * drag (whose `pointerup` then ends the press). A `pointerdown` that does come ends the wait.
 */
function restoreFirstPress(pointerId: number) {
  const done = new AbortController();
  const options = { capture: true, signal: done.signal };
  window.addEventListener('pointerdown', () => done.abort(), options);
  window.addEventListener(
    'mousedown',
    (event) => {
      done.abort();
      const { button, buttons, clientX, clientY } = event;
      event.target?.dispatchEvent(
        // A size and a pressure: without them React Aria takes it for a screen reader's and waits for the click.
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          composed: true,
          pointerId,
          pointerType: 'mouse',
          isPrimary: true,
          width: 1,
          height: 1,
          pressure: 0.5,
          button,
          buttons,
          clientX,
          clientY,
        }),
      );
    },
    options,
  );
}

/**
 * The chapters of a course in their order (CRS-004), on the line of the course page. Reordering works three ways, all through `onChange`: dragging a
 * row (pointer), the "Nahoru" / "Dolů" buttons, and Alt+↑ / Alt+↓ on a focused row (keyboard, WCAG 2.1.1 and 2.5.7).
 * Every move is announced in a polite live region ("… je teď na pozici 2 z 5"), and the keyboard stays on the moved
 * chapter. The order is saved with the course (the page's "Uložit"). A chapter the viewer's course grants do not
 * reach is marked (ADR 0010 R100, CRS-038: "Jen zpřístupnění spoluvlastníků" / "Mimo zpřístupnění kurzu"), unless her
 * grants reach every chapter (`reachesAll`: the viewer is an admin).
 */
export function ChapterOrder({
  items,
  viewerId,
  reachesAll = false,
  seen,
  removalWarning,
  removalImpact,
  onChange,
}: {
  items: readonly EditorChapter[];
  viewerId?: string | undefined;
  reachesAll?: boolean;
  /** Whether students see the chapter; null = not known. */
  seen?: (chapter: EditorChapter) => Seen | null;
  /** What removing the chapter takes from students, said before it; null = nothing, so it goes at once. */
  removalWarning?: (chapter: EditorChapter) => readonly string[] | null;
  /** How many students lose it (CRS-048), under the warning. */
  removalImpact?: (chapterId: string) => ReactNode;
  onChange: (items: readonly EditorChapter[]) => void;
}) {
  const { t } = useTranslation('courses');
  const [announcement, setAnnouncement] = useState('');
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  // Where the keyboard goes after a move: the same button of the moved row, or its other one at either end.
  const focusRef = useRef<{ id: string; direction: 'up' | 'down' } | null>(null);
  // After a removal (else the keyboard falls to the page's start): "Odebrat" of the row now in its place, of the row
  // above when the last one went, or "Přidat kapitolu" when none is left.
  const removedAtRef = useRef<number | null>(null);
  /** The pointer of the last press on a row: the one a drag starts with. */
  const pointerRef = useRef(1);
  /** The chapter asked about, with what is said of it. */
  const [asked, setAsked] = useState<{ chapterId: string; name: string; lines: readonly string[] } | null>(null);

  useEffect(() => {
    const at = removedAtRef.current;
    if (at !== null) {
      removedAtRef.current = null;
      const neighbour = items[Math.min(at, items.length - 1)];
      document.getElementById(neighbour ? removeId(neighbour.chapterId) : ADD_CHAPTER_ID)?.focus();
      return;
    }
    const target = focusRef.current;
    if (!target) return;
    focusRef.current = null;
    const other = target.direction === 'up' ? 'down' : 'up';
    const usable = (direction: 'up' | 'down') => {
      const button = document.getElementById(moveId(target.id, direction));
      return button && !button.hasAttribute('disabled') ? button : null;
    };
    (usable(target.direction) ?? usable(other))?.focus();
  }, [items]);

  const moveTo = (from: number, to: number, direction?: 'up' | 'down') => {
    const next = move(items, from, to);
    if (next === items) return;
    const chapter = items[from]!;
    if (direction) focusRef.current = { id: chapter.chapterId, direction };
    onChange(next);
    setAnnouncement(
      t('editor.chapters.moved', {
        name: chapter.name,
        position: next.indexOf(chapter) + 1,
        total: next.length,
      }),
    );
  };

  const remove = (index: number) => {
    const chapter = items[index]!;
    removedAtRef.current = index;
    onChange(items.filter((_, i) => i !== index));
    setAnnouncement(t('editor.chapters.removed', { name: chapter.name }));
  };

  const askRemove = (index: number) => {
    const chapter = items[index]!;
    const lines = removalWarning?.(chapter);
    if (!lines) return remove(index);
    setAsked({ chapterId: chapter.chapterId, name: chapter.name, lines });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLLIElement>, index: number) => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    const up = event.key === 'ArrowUp';
    moveTo(index, up ? index - 1 : index + 1, up ? 'up' : 'down');
  };

  const seenText: Record<Seen, string> = {
    draft: t('editor.chapters.seen.draft'),
    yes: t('editor.chapters.seen.yes'),
    other: t('editor.chapters.seen.other'),
    courseDraft: t('editor.chapters.seen.courseDraft'),
    no: t('editor.chapters.seen.no'),
  };

  const steps: TimelineStep[] = items.map((chapter, index) => {
    const reach = reachBadge(chapter.grantingOwnerIds, viewerId, reachesAll);
    const students = seen ? seen(chapter) : chapter.state === 'draft' ? 'draft' : null;
    return {
      id: chapter.chapterId,
      name: chapter.name,
      badges: (
        <>
          {/* A line of text, not a badge: it wraps on a narrow screen. */}
          {students ? <p className={styles.meta}>{seenText[students]}</p> : null}
          {reach ? (
            <StatusBadge tone="info" label={reach === 'coOwners' ? t('foreign.coOwners') : t('foreign.outside')} />
          ) : null}
        </>
      ),
      actions: (
        <>
          <Button
            variant="quiet"
            id={moveId(chapter.chapterId, 'up')}
            isDisabled={index === 0}
            aria-label={t('editor.chapters.up', { name: chapter.name })}
            onPress={() => moveTo(index, index - 1, 'up')}
          >
            {t('editor.chapters.upShort')}
          </Button>
          <Button
            variant="quiet"
            id={moveId(chapter.chapterId, 'down')}
            isDisabled={index === items.length - 1}
            aria-label={t('editor.chapters.down', { name: chapter.name })}
            onPress={() => moveTo(index, index + 1, 'down')}
          >
            {t('editor.chapters.downShort')}
          </Button>
          <Button
            variant="quiet"
            id={removeId(chapter.chapterId)}
            aria-label={t('editor.chapters.remove', { name: chapter.name })}
            onPress={() => askRemove(index)}
          >
            {t('editor.chapters.removeShort')}
          </Button>
        </>
      ),
      item: {
        draggable: true,
        'data-dragging': dragging === chapter.chapterId ? '' : undefined,
        'data-over': over === chapter.chapterId && dragging !== chapter.chapterId ? '' : undefined,
        'aria-describedby': 'course-order-help',
        onKeyDown: (event) => onKeyDown(event, index),
        onPointerDown: (event) => {
          pointerRef.current = event.pointerId;
        },
        onDragStart: (event) => {
          setDragging(chapter.chapterId);
          event.dataTransfer.effectAllowed = 'move';
          // Firefox starts a drag only with data set.
          event.dataTransfer.setData('text/plain', chapter.chapterId);
        },
        onDragOver: (event) => {
          if (dragging === null) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          setOver(chapter.chapterId);
        },
        onDragLeave: () => setOver((current) => (current === chapter.chapterId ? null : current)),
        onDrop: (event) => {
          event.preventDefault();
          const from = items.findIndex((c) => c.chapterId === dragging);
          setDragging(null);
          setOver(null);
          if (from >= 0) moveTo(from, index);
        },
        onDragEnd: () => {
          restoreFirstPress(pointerRef.current);
          setDragging(null);
          setOver(null);
        },
      },
    };
  });

  return (
    <div className={styles.order}>
      {items.length === 0 ? (
        <p className={styles.muted}>{t('editor.chapters.empty')}</p>
      ) : (
        <>
          <p id="course-order-help" className={styles.muted}>
            {t('editor.chapters.help')}
          </p>
          <ChapterTimeline label={t('editor.chapters.list')} steps={steps} />
        </>
      )}
      <LazyDialog
        isOpen={asked !== null}
        onOpenChange={(open) => !open && setAsked(null)}
        role="alertdialog"
        title={t('editor.chapters.removeDialog.title', { name: asked?.name ?? '' })}
        closeLabel={t('editor.chapters.removeDialog.close')}
        actions={() => (
          <>
            <Button variant="secondary" autoFocus onPress={() => setAsked(null)}>
              {t('editor.chapters.removeDialog.keep')}
            </Button>
            <Button
              variant="danger"
              onPress={() => {
                const index = items.findIndex((c) => c.chapterId === asked?.chapterId);
                setAsked(null);
                if (index >= 0) remove(index);
              }}
            >
              {t('editor.chapters.removeDialog.confirm')}
            </Button>
          </>
        )}
      >
        {asked?.lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
        {asked ? removalImpact?.(asked.chapterId) : null}
      </LazyDialog>
      <p id="course-order-live" role="status" aria-live="polite" className={styles.live}>
        {announcement}
      </p>
    </div>
  );
}
