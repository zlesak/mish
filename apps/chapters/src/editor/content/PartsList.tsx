// The outline of the chapter (CH-060): the way of editing, the introduction and the subchapters, with the shown one's
// model. In a chunk of its own: the editor's chunk is at the limit of its route (nfr.md).
import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import { DragHandle } from '@mish/remote-kit/drag-handle';
import { ALT_ARROWS, altArrow, startDrag } from '@mish/remote-kit/drag-order';
import { ModelThumb } from '@mish/remote-kit/model-thumb';
import { MoreMenu } from '@mish/remote-kit/more-menu';
import { Button } from '@mish/ui/button';
import { OutlinePanel, useNarrowOutline } from '@mish/ui/outline-panel';
import { ViewSwitch } from '@mish/ui/view-switch';
import type { ContentEditorProps } from '../adapter';
// Types only: a value from the editor's chunk would stop the bundler from joining that chunk's modules (size).
import type { Part } from './parts';
import type { PartNames, PartsActions, PartsProps } from './PartsNav';

/** The row's menu button, as `MoreMenu` marks it. */
const MENU = '[data-control="menu"]';
/** What the subchapter under the caret brings with it: its model. */
const DETAIL = '.mish-parts-detail';
/** Long enough for a closed panel to be done with the focus. */
const LEAVE_MS = 60;

export default function PartsList({
  parts,
  current,
  actions,
  faulty,
  warned,
  names: { titled, title, name },
  open,
  onOpenChange,
  byPart,
  onByPartChange,
  head,
  detail,
  thumbs,
  moved,
}: PartsProps & {
  actions: PartsActions;
  names: PartNames;
  /** Narrow windows: whether the panel is open. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  byPart: boolean;
  onByPartChange: (byPart: boolean) => void;
  head?: ReactNode;
  /** Under the shown part's row. */
  detail?: ReactNode;
  thumbs?: ContentEditorProps['thumbs'] | undefined;
  /** The subchapter just moved, with the way back. */
  moved?: { key: string; said: string | null; undo?: (() => void) | undefined } | undefined;
  faulty?: ReadonlySet<string> | undefined;
  warned?: ReadonlySet<string> | undefined;
}) {
  const { t } = useTranslation('chapters');
  const narrow = useNarrowOutline();
  const rootRef = useRef<HTMLElement>(null);
  const intro = parts[0]?.key === '' && parts[0].from === 0;
  const listed = intro ? parts : titled;
  const shown = parts.find((part) => part.key === current);
  const index = titled.findIndex((part) => part.key === current);
  const summary =
    index < 0
      ? t('editor.models.intro')
      : t('editor.parts.summary', { number: index + 1, count: titled.length, title: title(titled[index]!) });

  const rows = () => Array.from(rootRef.current?.querySelectorAll<HTMLElement>('[data-part]') ?? []);
  /** The keyboard goes to a control of a subchapter's row, once the list is drawn anew. */
  const keepFocus = (key: string, control: 'item' | 'menu') =>
    requestAnimationFrame(() => {
      const row = rootRef.current?.querySelector(`[data-key="${CSS.escape(key)}"]`);
      const target = row?.querySelector<HTMLElement>(control === 'menu' ? `${MENU} button` : '.mish-parts-item');
      target?.focus();
    });
  /** What goes to the text: the panel of a narrow window closes first, and gives its focus back before. */
  const leave = (act: () => void) => {
    if (!narrow || !open) return act();
    onOpenChange(false);
    setTimeout(act, LEAVE_MS);
  };
  const move = (part: Part, to: number, control: 'item' | 'menu') => {
    if (to < 0 || to >= titled.length) return;
    actions.move(part, to);
    keepFocus(part.key, control);
  };

  return (
    <OutlinePanel
      title={t('editor.parts.outline')}
      summary={summary}
      closeLabel={t('common:lazyFailed.close')}
      open={open}
      onOpenChange={onOpenChange}
      head={head}
    >
      <ViewSwitch
        label={t('editor.parts.view')}
        value={String(byPart)}
        options={[false, true].map((value) => ({
          id: String(value),
          label: value ? t('editor.parts.byPart') : t('editor.parts.whole'),
        }))}
        onChange={(value) => leave(() => onByPartChange(value === 'true'))}
      />
      <nav ref={rootRef} className="mish-parts-nav" aria-label={t('editor.parts.list')}>
        {narrow ? (
          <p role="status" className="mish-parts-said">
            {moved?.said}
          </p>
        ) : null}
        <ol className="mish-parts-list">
          {listed.map((part) => {
            const at = titled.indexOf(part);
            const onKeyDown = (event: KeyboardEvent) => {
              const by = altArrow(event);
              const from = event.target as HTMLElement;
              // Not from the open menu, whose keys reach here through React but not through the page, nor from the
              // model under the row.
              if (!by || at < 0 || !event.currentTarget.contains(from)) return;
              if (from.closest(DETAIL)) return;
              event.preventDefault();
              event.stopPropagation();
              move(part, at + by, (event.target as HTMLElement).closest(MENU) ? 'menu' : 'item');
            };
            return (
              <li
                key={part.key || 'intro'}
                className="mish-parts-row"
                data-key={part.key}
                {...(at < 0 ? null : { 'data-part': true })}
                // Before the menu's button, which opens on an arrow down.
                onKeyDownCapture={onKeyDown}
              >
                {at < 0 ? null : (
                  <DragHandle onPointerDown={(event) => startDrag(event, rows, at, (to) => move(part, to, 'item'))} />
                )}
                <button
                  type="button"
                  className="mish-parts-item"
                  aria-current={part.key === current ? 'true' : undefined}
                  onClick={(event) => {
                    // WebKit does not focus a clicked button.
                    event.currentTarget.focus();
                    leave(() => {
                      actions.open(part);
                      // From the panel of a narrow window the author goes on to write.
                      if (narrow) actions.write(part);
                    });
                    if (!narrow) keepFocus(part.key, 'item');
                  }}
                >
                  {name(part)}
                  {faulty?.has(part.key) ? (
                    <span role="img" aria-label={t('editor.models.faulty')} className="mish-parts-fault" />
                  ) : warned?.has(part.key) ? (
                    <span role="img" aria-label={t('editor.parts.warned')} className="mish-parts-warn" />
                  ) : null}
                </button>
                {thumbs?.has(part.key) && part.key !== current ? (
                  <span className="mish-parts-thumb" aria-hidden="true">
                    <ModelThumb {...thumbs.get(part.key)!} />
                  </span>
                ) : null}
                {at < 0 ? null : (
                  <MoreMenu
                    label={t('editor.parts.menuOf', { row: name(part) })}
                    actions={[
                      {
                        label: t('editor.parts.rename'),
                        run: () => leave(() => actions.rename(part)),
                      },
                      {
                        label: t('editor.parts.up'),
                        shortcut: ALT_ARROWS.up,
                        isDisabled: at === 0,
                        run: () => move(part, at - 1, 'menu'),
                      },
                      {
                        label: t('editor.parts.down'),
                        shortcut: ALT_ARROWS.down,
                        isDisabled: at === titled.length - 1,
                        run: () => move(part, at + 1, 'menu'),
                      },
                      { label: t('editor.parts.remove'), run: () => leave(() => actions.remove(part)) },
                    ]}
                  />
                )}
                {moved?.key === part.key && moved.undo ? (
                  <div className="mish-parts-undo">
                    <Button variant="quiet" onPress={moved.undo}>
                      {t('editor.parts.undo')}
                    </Button>
                  </div>
                ) : null}
                {part.key === current && detail ? <div className="mish-parts-detail">{detail}</div> : null}
              </li>
            );
          })}
        </ol>
      </nav>
      <div className="mish-parts-actions">
        <Button variant="quiet" onPress={() => leave(actions.add)}>
          {t('editor.parts.add')}
        </Button>
        {!intro && shown ? (
          <Button variant="quiet" onPress={() => leave(actions.addIntro)}>
            {t('editor.parts.addIntro')}
          </Button>
        ) : null}
      </div>
    </OutlinePanel>
  );
}
