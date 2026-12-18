import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { StatusBadge } from '@mish/ui/status-badge';
import { move, reachBadge, type EditorChapter } from './order';
import styles from './courses.module.css';

const moveId = (chapterId: string, direction: 'up' | 'down') => `course-move-${direction}-${chapterId}`;
const removeId = (chapterId: string) => `course-remove-${chapterId}`;
/** The editor's "Přidat kapitolu" button: where the keyboard goes once the last chapter is removed. */
export const ADD_CHAPTER_ID = 'course-chapter-add';

/**
 * The chapters of a course in their order (CRS-004). Reordering works three ways, all through `onChange`: dragging a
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
  onChange,
}: {
  items: readonly EditorChapter[];
  viewerId?: string | undefined;
  reachesAll?: boolean;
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

  const onKeyDown = (event: KeyboardEvent<HTMLLIElement>, index: number) => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    const up = event.key === 'ArrowUp';
    moveTo(index, up ? index - 1 : index + 1, up ? 'up' : 'down');
  };

  return (
    <div className={styles.order}>
      {items.length === 0 ? (
        <p className={styles.muted}>{t('editor.chapters.empty')}</p>
      ) : (
        <>
          <p id="course-order-help" className={styles.muted}>
            {t('editor.chapters.help')}
          </p>
          <ol className={styles.orderList} aria-label={t('editor.chapters.list')}>
            {items.map((chapter, index) => (
              <li
                key={chapter.chapterId}
                className={styles.orderRow}
                data-dragging={dragging === chapter.chapterId ? '' : undefined}
                data-over={over === chapter.chapterId && dragging !== chapter.chapterId ? '' : undefined}
                draggable
                aria-describedby="course-order-help"
                onKeyDown={(event) => onKeyDown(event, index)}
                onDragStart={(event) => {
                  setDragging(chapter.chapterId);
                  event.dataTransfer.effectAllowed = 'move';
                  // Firefox starts a drag only with data set.
                  event.dataTransfer.setData('text/plain', chapter.chapterId);
                }}
                onDragOver={(event) => {
                  if (dragging === null) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                  setOver(chapter.chapterId);
                }}
                onDragLeave={() => setOver((current) => (current === chapter.chapterId ? null : current))}
                onDrop={(event) => {
                  event.preventDefault();
                  const from = items.findIndex((c) => c.chapterId === dragging);
                  setDragging(null);
                  setOver(null);
                  if (from >= 0) moveTo(from, index);
                }}
                onDragEnd={() => {
                  setDragging(null);
                  setOver(null);
                }}
              >
                <span className={styles.handle} aria-hidden="true" />
                <span className={styles.position}>{index + 1}.</span>
                <span className={styles.orderMain}>
                  <span className={styles.orderName}>{chapter.name}</span>
                  <span className={styles.meta}>
                    {chapter.state === 'draft' ? <StatusBadge tone="neutral" label={t('state.draft')} /> : null}
                    {(() => {
                      const badge = reachBadge(chapter.grantingOwnerIds, viewerId, reachesAll);
                      if (!badge) return null;
                      const label = badge === 'coOwners' ? t('foreign.coOwners') : t('foreign.outside');
                      return <StatusBadge tone="info" label={label} />;
                    })()}
                  </span>
                </span>
                <span className={styles.orderActions}>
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
                    onPress={() => remove(index)}
                  >
                    {t('editor.chapters.removeShort')}
                  </Button>
                </span>
              </li>
            ))}
          </ol>
        </>
      )}
      <p id="course-order-live" role="status" aria-live="polite" className={styles.live}>
        {announcement}
      </p>
    </div>
  );
}
