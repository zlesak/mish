// The names of the subchapters and Previous/Next of "by subchapter" (CH-060). The list is PartsList.tsx, loaded when it
// is first shown. The document stays the editor's: everything here only asks for a change.
import { useRef } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { hasIntro, type Part } from './parts';

export interface PartsActions {
  /** The keyboard goes to the start of the part's text. */
  write: (part: Part) => void;
  open: (part: Part) => void;
  add: () => void;
  addIntro: () => void;
  rename: (part: Part) => void;
  /** `to`: the place among the subchapters, counted from 0. */
  move: (part: Part, to: number) => void;
  remove: (part: Part) => void;
}

export interface PartsProps {
  parts: readonly Part[];
  current: string;
}

export type PartNames = ReturnType<typeof usePartNames>;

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
