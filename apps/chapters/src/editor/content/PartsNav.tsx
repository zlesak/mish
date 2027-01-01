// The list of subchapters and Previous/Next of "by subchapter" (CH-060). Under the editor's chunk, so it costs the
// editor route no first load of its own. The document stays the editor's: everything here only asks for a change.
import { useRef, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { hasIntro, type Part } from './parts';

export interface PartsActions {
  open: (part: Part) => void;
  add: () => void;
  addIntro: () => void;
  rename: (part: Part) => void;
  move: (part: Part, by: -1 | 1) => void;
  remove: (part: Part) => void;
}

export interface PartsProps {
  parts: readonly Part[];
  current: string;
}

export function usePartNames(parts: readonly Part[]) {
  const { t } = useTranslation('chapters');
  const titled = parts.filter((part) => part.key !== '');
  const title = (part: Part) => part.title || t('editor.models.untitled');
  return {
    titled,
    title,
    name: (part: Part) =>
      part.key === ''
        ? t('editor.models.intro')
        : t('editor.models.row', { number: titled.findIndex((p) => p.key === part.key) + 1, title: title(part) }),
  };
}

export function PartsList({
  parts,
  current,
  actions,
  faulty,
}: PartsProps & { actions: PartsActions; faulty?: ReadonlySet<string> | undefined }) {
  const { t } = useTranslation('chapters');
  const { titled, title, name } = usePartNames(parts);
  // Narrow windows show the list only when asked (editor.css).
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const listed = hasIntro(parts) ? parts : titled;
  const shown = parts.find((part) => part.key === current);
  const index = titled.findIndex((part) => part.key === current);
  const summary =
    index < 0
      ? t('editor.models.intro')
      : t('editor.parts.summary', { number: index + 1, count: titled.length, title: title(titled[index]!) });

  /** After a list step the keyboard stays where it was, or on the shown part's name. */
  const keepFocus = (action?: string) =>
    requestAnimationFrame(() => {
      const root = rootRef.current;
      const same = action ? root?.querySelector<HTMLButtonElement>(`[data-action="${action}"]:enabled`) : null;
      const target = same ?? root?.querySelector<HTMLElement>('[aria-current]');
      // Folded away on a narrow screen: the button that unfolds it names the shown part.
      (target && (target.checkVisibility?.() ?? true) ? target : toggleRef.current)?.focus();
    });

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
          {listed.map((part) => (
            <li key={part.key || 'intro'}>
              <button
                type="button"
                className="mish-parts-item"
                aria-current={part.key === current ? 'true' : undefined}
                onClick={() => {
                  actions.open(part);
                  setOpen(false);
                  keepFocus();
                }}
              >
                {name(part)}
                {faulty?.has(part.key) ? (
                  <span role="img" aria-label={t('editor.models.faulty')} className="mish-parts-fault" />
                ) : null}
              </button>
              {part.key === current && part.key !== '' ? (
                <div className="mish-parts-actions">
                  <Button
                    variant="quiet"
                    data-action="up"
                    aria-label={t('editor.parts.upOf', { row: name(part) })}
                    isDisabled={part.key === titled[0]?.key}
                    onPress={() => {
                      actions.move(part, -1);
                      keepFocus('up');
                    }}
                  >
                    {t('editor.parts.up')}
                  </Button>
                  <Button
                    variant="quiet"
                    data-action="down"
                    aria-label={t('editor.parts.downOf', { row: name(part) })}
                    isDisabled={part.key === titled.at(-1)?.key}
                    onPress={() => {
                      actions.move(part, 1);
                      keepFocus('down');
                    }}
                  >
                    {t('editor.parts.down')}
                  </Button>
                  <Button
                    variant="quiet"
                    aria-label={t('editor.parts.renameOf', { row: name(part) })}
                    onPress={() => {
                      setOpen(false);
                      actions.rename(part);
                    }}
                  >
                    {t('editor.parts.rename')}
                  </Button>
                  <Button
                    variant="quiet"
                    aria-label={t('editor.parts.removeOf', { row: name(part) })}
                    onPress={() => actions.remove(part)}
                  >
                    {t('editor.parts.remove')}
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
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
          {!hasIntro(parts) && shown ? (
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

/** "Předchozí" and "Další" under the text. */
export function PartsSteps({ parts, current, onOpen }: PartsProps & { onOpen: (part: Part) => void }) {
  const { t } = useTranslation('chapters');
  const { name } = usePartNames(parts);
  const rootRef = useRef<HTMLDivElement>(null);
  const listed = hasIntro(parts) ? parts : parts.filter((part) => part.key !== '');
  const index = listed.findIndex((part) => part.key === current);
  const names = [
    (row: string) => t('editor.parts.previousOf', { row }),
    (row: string) => t('editor.parts.nextOf', { row }),
  ] as const;
  const step = (by: -1 | 1) => {
    const part = listed[index + by];
    const label = part ? name(part) : '';
    return (
      <Button
        variant="quiet"
        data-step={by}
        isDisabled={!part}
        {...(part ? { 'aria-label': names[by < 0 ? 0 : 1](label) } : null)}
        onPress={() => {
          if (!part) return;
          onOpen(part);
          // At the first or last part the button is off: the keyboard goes to the other one.
          requestAnimationFrame(() => {
            const find = (step: number) => rootRef.current?.querySelector<HTMLButtonElement>(`[data-step="${step}"]`);
            const same = find(by);
            if (same?.disabled) find(-by)?.focus();
            else if (document.activeElement === document.body) same?.focus();
          });
        }}
      >
        {by < 0 ? t('editor.parts.previous') : t('editor.parts.next')}
      </Button>
    );
  };
  return (
    <div ref={rootRef} className="mish-parts-steps">
      {step(-1)}
      {step(1)}
    </div>
  );
}
