// The list of subchapters of "by subchapter" (CH-060), in a chunk of its own: the editor's chunk is at the limit of its
// route (nfr.md), and only this way of editing shows the list.
import { useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from '@mish/i18n';
import { DragHandle } from '@mish/remote-kit/drag-handle';
import { ALT_ARROWS, altArrow, startDrag } from '@mish/remote-kit/drag-order';
import { MoreMenu } from '@mish/remote-kit/more-menu';
import { Button } from '@mish/ui/button';
// Types only: a value from the editor's chunk would stop the bundler from joining that chunk's modules (size).
import type { Part } from './parts';
import type { PartNames, PartsActions, PartsProps } from './PartsNav';

/** The row's menu button, as `MoreMenu` marks it. */
const MENU = '[data-control="menu"]';

export default function PartsList({
  parts,
  current,
  actions,
  faulty,
  names: { titled, title, name },
}: PartsProps & { actions: PartsActions; faulty?: ReadonlySet<string> | undefined; names: PartNames }) {
  const { t } = useTranslation('chapters');
  // Narrow windows show the list only when asked (editor.css).
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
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
      // Folded away on a narrow screen: the button that unfolds it names the shown part.
      (target && (target.checkVisibility?.() ?? true) ? target : toggleRef.current)?.focus();
    });
  const move = (part: Part, to: number, control: 'item' | 'menu') => {
    if (to < 0 || to >= titled.length) return;
    actions.move(part, to);
    keepFocus(part.key, control);
  };

  return (
    <nav ref={rootRef} className="mish-parts-nav" aria-label={t('editor.parts.list')}>
      <button
        ref={toggleRef}
        type="button"
        className="mish-parts-toggle"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span>{summary}</span>
        <span className="mish-editor-chevron" aria-hidden="true" />
      </button>
      <div className="mish-parts-body" data-open={open}>
        <ol className="mish-parts-list">
          {listed.map((part) => {
            const at = titled.indexOf(part);
            const onKeyDown = (event: KeyboardEvent) => {
              const by = altArrow(event);
              // Not from the open menu, whose keys reach here through React but not through the page.
              if (!by || at < 0 || !event.currentTarget.contains(event.target as Node)) return;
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
                    actions.open(part);
                    setOpen(false);
                    keepFocus(part.key, 'item');
                  }}
                >
                  {name(part)}
                  {faulty?.has(part.key) ? (
                    <span role="img" aria-label={t('editor.models.faulty')} className="mish-parts-fault" />
                  ) : null}
                </button>
                {at < 0 ? null : (
                  <MoreMenu
                    label={t('editor.parts.menuOf', { row: name(part) })}
                    actions={[
                      {
                        label: t('editor.parts.rename'),
                        run: () => {
                          setOpen(false);
                          actions.rename(part);
                        },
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
                      { label: t('editor.parts.remove'), run: () => actions.remove(part) },
                    ]}
                  />
                )}
              </li>
            );
          })}
        </ol>
        <div className="mish-parts-actions">
          <Button
            variant="quiet"
            onPress={() => {
              setOpen(false);
              actions.add();
            }}
          >
            {t('editor.parts.add')}
          </Button>
          {!intro && shown ? (
            <Button
              variant="quiet"
              onPress={() => {
                setOpen(false);
                actions.addIntro();
              }}
            >
              {t('editor.parts.addIntro')}
            </Button>
          ) : null}
        </div>
      </div>
    </nav>
  );
}
