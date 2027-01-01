// One control for the model a chapter, a subchapter or a question holds (#994): what is assigned, and what can be done
// with it. Texts and actions are the caller's.
import { useId, useRef, useState } from 'react';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import { ModelThumb, modelSign } from './ModelThumb';
import styles from './ModelControl.module.css';

// The menu (React Aria popover) loads on the first press, never with the editor page.
const MenuButton = lazyRetry(() => import('@mish/ui/menu').then((m) => ({ default: m.MenuButton })));

/** Long enough for a closed menu to be done with the focus. */
const SETTLE_MS = 50;

export interface ModelControlAction {
  /** Unlike in every other action of the control. */
  label: string;
  run: () => void;
}

export interface ModelControlProps {
  id?: string;
  /** Accessible name; it holds the text shown on the control. */
  label: string;
  /** The assigned model; absent where none is. */
  model?: { id: string; name: string; pictureId?: string | null | undefined } | undefined;
  /** Shown in place of the name without a model. */
  empty: string;
  /** A line under `empty`; read as the description of the control, it is not in its name. */
  hint?: string | undefined;
  /** With one action a press runs it; with more it opens a menu of them. */
  actions: readonly ModelControlAction[];
  /** The missing model is what refused a save. */
  invalid?: boolean | undefined;
}

export function ModelControl({ id, label, model, empty, hint, actions, invalid }: ModelControlProps) {
  const hintId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState(false);
  const menu = actions.length > 1;
  // The menu left with its actions: the next one is pressed for anew. (Adjusted while rendering.)
  if (opened && !menu) setOpened(false);

  const focusTrigger = () => boxRef.current?.querySelector('button')?.focus();
  const run = (action: ModelControlAction) => {
    // After the menu has closed: what the action opens gives the focus back to the control, not to a gone item.
    setTimeout(() => {
      focusTrigger();
      action.run();
      // The control may be another button now (the model taken away).
      setTimeout(() => {
        if (document.activeElement === document.body) focusTrigger();
      }, SETTLE_MS);
    }, 0);
  };

  const className = [styles.control, model ? '' : styles.empty, invalid ? styles.invalid : '']
    .filter(Boolean)
    .join(' ');
  // With a line under it the name is a text of its own in the button: an `aria-label` would have to hold that line too
  // (WCAG 2.5.3), and it is the description already.
  const named = !menu && !model && !!hint;
  const content = (
    <>
      {model ? (
        <ModelThumb modelId={model.id} pictureId={model.pictureId} />
      ) : (
        <span className={styles.sign}>{modelSign}</span>
      )}
      <span className={styles.text}>
        {named ? <span className={styles.label}>{label}</span> : null}
        <span className={styles.name} aria-hidden={named || undefined}>
          {model ? model.name : empty}
        </span>
        {!model && hint ? (
          <span id={hintId} className={styles.hint} aria-hidden="true">
            {hint}
          </span>
        ) : null}
      </span>
      {menu ? <span className={styles.chevron} aria-hidden="true" /> : null}
    </>
  );
  const button = (
    <button
      type="button"
      id={id}
      className={className}
      aria-label={named ? undefined : label}
      aria-haspopup={menu ? 'menu' : 'dialog'}
      aria-expanded={menu ? false : undefined}
      aria-describedby={!model && hint ? hintId : undefined}
      // WebKit does not focus a clicked button: a dialog would give the focus back to the page (#724).
      onClick={(event) => {
        event.currentTarget.focus();
        if (menu) setOpened(true);
        else actions[0]?.run();
      }}
    >
      {content}
    </button>
  );
  return (
    <div ref={boxRef} className={styles.box}>
      {menu && opened ? (
        <LazySection onClose={() => setOpened(false)} fallback={button}>
          <MenuButton
            {...(id ? { id } : {})}
            className={className ?? ''}
            aria-label={label}
            noChevron
            openOnMount
            items={actions.map((a) => ({ id: a.label, label: a.label }))}
            onAction={(key) => {
              const action = actions.find((a) => a.label === key);
              if (action) run(action);
            }}
          >
            {content}
          </MenuButton>
        </LazySection>
      ) : (
        button
      )}
    </div>
  );
}
