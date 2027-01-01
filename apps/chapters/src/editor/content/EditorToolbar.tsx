// The chapter editor's toolbar (M3-14): one row of icon buttons in groups (undo/redo · block type · inline formats ·
// lists · "Vložit" and, inside a table, "Úpravy tabulky"), WAI-ARIA toolbar pattern (one Tab stop, arrow keys, Home/End),
// a tooltip with the shortcut on every icon, and an overflow: what does not fit in the row moves into "Další", the row
// never wraps and the page never scrolls sideways. No font, size, colour or alignment tools: chapters have no text
// styling (M2), the students' renderer would ignore it. Entering a table moves nothing: the row is always measured
// with the room for its tools, and where they have none, they are the first items of "Další", which then holds at least
// the last icon too, so that it is there outside a table as well. In a long chapter the row
// stays at the top of the window (editor.css). The editor commands stay in TiptapEditor.tsx.
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import type { MenuAction, MenuButtonProps } from '@mish/ui/menu';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import { ToolbarIcon, type ToolbarIconName } from './ToolbarIcons';

// React Aria's popover stack, loaded with the first menu pressed. `onShown` says that the real trigger is there.
const Menu = lazyRetry(async () => {
  const { MenuButton } = await import('@mish/ui/menu');
  return {
    default: function Menu({ onShown, ...props }: MenuButtonProps & { onShown: () => void }) {
      useLayoutEffect(onShown, [onShown]);
      return <MenuButton {...props} openOnMount />;
    },
  };
});

/**
 * A menu trigger whose code is loaded when it is first needed: the editor route's first load stays inside its budget
 * (nfr.md: the menu is not part of any first load). Until then a plain button of the same look stands in; pressing it
 * loads the menu, which opens on mount as if the user had pressed the real trigger.
 */
function ToolbarMenu({ children, ...props }: MenuButtonProps) {
  const [asked, setAsked] = useState(false);
  const [shown, setShown] = useState(false);
  const onShown = useCallback(() => setShown(true), []);
  return (
    <>
      {shown ? null : (
        <Button variant="quiet" aria-haspopup="menu" aria-expanded={false} onPress={() => setAsked(true)}>
          {children}
          <span className="mish-editor-chevron" aria-hidden="true" />
        </Button>
      )}
      {/* A section of its own (#527): a menu that does not load is a message over the page, the editor stays. */}
      {asked ? (
        <LazySection
          onClose={() => {
            setAsked(false);
            setShown(false);
          }}
        >
          <Menu {...props} onShown={onShown}>
            {children}
          </Menu>
        </LazySection>
      ) : null}
    </>
  );
}

const TOOLS_HEIGHT_VAR = '--mish-sticky-tools-height';
/** As in the save bar: a keyboard takes more than this of the window. */
const KEYBOARD_PX = 150;

export type ToolGroup = 'history' | 'inline' | 'lists';

/** An icon button. Order of the array = order in the row (what moves into "Další" first: LEAVES_FIRST). */
export interface ToolbarTool {
  id: string;
  group: ToolGroup;
  label: string;
  icon: ToolbarIconName;
  /** "Mod+B", "Mod+Shift+S": Mod is ⌘ on a Mac and Ctrl elsewhere. */
  shortcut?: string;
  /** Only for toggles. */
  pressed?: boolean;
  disabled?: boolean;
  onPress: () => void;
}

/** A menu entry ("Vložit", "Úpravy tabulky"). */
export interface ToolbarMenuItem {
  id: string;
  label: string;
  /** "Mod+Shift+A": shown in the menu after the label, "(Ctrl+Shift+A)" (DEVCR-M3-14 NIT 2). */
  shortcut?: string;
  pressed?: boolean;
  disabled?: boolean;
  hidden?: boolean;
  onPress: () => void;
}

export interface EditorToolbarProps {
  ready: boolean;
  tools: ToolbarTool[];
  blockType: { value: string; options: { value: string; text: string }[]; onChange: (value: string) => void };
  insertItems: ToolbarMenuItem[];
  tableItems: ToolbarMenuItem[];
}

const isMac = () =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** "Mod+Shift+S" for the tooltip: "⌘⇧S" on a Mac, "Ctrl+Shift+S" elsewhere. */
export function shortcutText(shortcut: string, mac = isMac()): string {
  const keys = shortcut.split('+');
  if (!mac) return keys.map((key) => (key === 'Mod' ? 'Ctrl' : key)).join('+');
  return keys.map((key) => (key === 'Mod' ? '⌘' : key === 'Shift' ? '⇧' : key)).join('');
}

/** `aria-keyshortcuts`: both spellings, the platform's own one is the one that works. */
const ariaShortcut = (shortcut: string) => `${shortcut.replace('Mod', 'Control')} ${shortcut.replace('Mod', 'Meta')}`;

/**
 * Which buttons leave the row first when it is too narrow: the rare formats, then history (a tablet has no shortcut for
 * it, so it stays long), lists and the link, then the common formats (bold goes last).
 */
const LEAVES_FIRST = [
  'code',
  'strike',
  'undo',
  'redo',
  'orderedList',
  'bulletList',
  'link',
  'underline',
  'italic',
  'bold',
];
const leaveRank = (id: string) => LEAVES_FIRST.indexOf(id);

const GROUPS: ToolGroup[] = ['history', 'inline', 'lists'];
/** Where the block type select sits in the row: after the history group. */
const SELECT_AFTER: ToolGroup = 'history';

interface Item {
  el: HTMLButtonElement | HTMLSelectElement;
  key: string;
}
/** The row's focusable items in DOM order: buttons and the select; menu popovers live outside the row. */
function itemsOf(bar: HTMLElement): Item[] {
  // Not the buttons of a menu's failure message, which floats over the page, nor of the room kept for a menu.
  const found = [...bar.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('select, button')];
  return found
    .filter((el) => !el.closest('[role=alert], [inert]'))
    .map((el) => ({
      el,
      key: el.dataset['toolItem'] ?? el.closest<HTMLElement>('[data-tool-wrap]')?.dataset['toolWrap'] ?? '',
    }));
}

interface Tip {
  text: string;
  /** The button the tooltip describes (it gets `aria-describedby`, the WAI-ARIA tooltip pattern). */
  owner: HTMLElement;
  /** Where the tooltip sits under its button, so that it never reaches past the row's ends. */
  align: 'start' | 'center' | 'end';
  x: number;
  y: number;
}

export function EditorToolbar({ ready, tools, blockType, insertItems, tableItems }: EditorToolbarProps) {
  const { t } = useTranslation('chapters');
  const frameRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [activeKey, setActiveKey] = useState('blockType');
  const [tip, setTip] = useState<Tip | null>(null);
  const tipId = useId();
  // A late webfont changes the buttons' widths without changing the row's: measure again once the fonts are in
  // (DEVCR-M3-14 NIT 3), otherwise the row could overflow (clipped) until the next resize.
  const [fontsReady, setFontsReady] = useState(0);
  useEffect(() => {
    let live = true;
    void document.fonts?.ready.then(() => {
      if (live) setFontsReady((n) => n + 1);
    });
    return () => {
      live = false;
    };
  }, []);
  // Overflow: how many icon buttons stay in the row and whether the table tools have their own button (everything, until
  // the row measures too wide).
  // The row's width and height, and the width of "Vložit": a change of the text size alone shows in its words.
  const [size, setSize] = useState('');
  const [fit, setFit] = useState(Number.POSITIVE_INFINITY);
  const [tableFolded, setTableFolded] = useState(false);
  // With the table tools folded at least one icon goes with them: "Další" is then shown outside a table too.
  const shown = Math.min(fit, tableFolded ? tools.length - 1 : tools.length);
  const hasTableMenu = tableItems.some((item) => !item.hidden);

  useEffect(() => {
    const bar = barRef.current;
    if (!bar || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement.style;
    const words = bar.querySelector<HTMLElement>('[data-tool-wrap="insert"]')!;
    const observer = new ResizeObserver(() => {
      setSize(`${bar.clientWidth}x${bar.offsetHeight}x${words.offsetWidth}`);
      // The room it takes at the top while it sticks: 0 while the form is hidden (student preview).
      root.setProperty(TOOLS_HEIGHT_VAR, `${bar.offsetHeight}px`);
    });
    observer.observe(bar);
    observer.observe(words);
    return () => {
      observer.disconnect();
      root.removeProperty(TOOLS_HEIGHT_VAR);
    };
  }, []);

  // An on-screen keyboard (not a pinch zoom) moves the window over the page: the row goes with its top edge.
  useEffect(() => {
    const viewport = window.visualViewport;
    const frame = frameRef.current;
    if (!viewport || !frame) return undefined;
    const follow = () => {
      const covered = window.innerHeight - viewport.height * viewport.scale;
      frame.style.setProperty('--mish-keyboard-top', `${covered > KEYBOARD_PX ? viewport.offsetTop : 0}px`);
    };
    follow();
    viewport.addEventListener('resize', follow);
    viewport.addEventListener('scroll', follow);
    return () => {
      viewport.removeEventListener('resize', follow);
      viewport.removeEventListener('scroll', follow);
    };
  }, []);

  // A new size or a different set of items measures from the full row again; a row that is too wide loses its last
  // button into "Další". A layout effect: it runs before the paint, so nothing flickers. Layout is the external system
  // being measured, which is what an effect is for.
  const layoutKey = `${size}|${tools.length}|${blockType.value}|${fontsReady}`;
  const measuredRef = useRef('');
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    if (measuredRef.current !== layoutKey) {
      measuredRef.current = layoutKey;
      if (shown < tools.length || tableFolded) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- start again from the full row after a size change
        setFit(Number.POSITIVE_INFINITY);
        setTableFolded(false);
        return;
      }
    }
    if (bar.scrollWidth <= bar.clientWidth) return;
    // The table tools give up their button before any icon leaves.
    if (!tableFolded) setTableFolded(true);
    else if (shown > 0) setFit(shown - 1);
  }, [layoutKey, shown, tools.length, tableFolded]);

  // Roving tabindex: the item last focused (or the first enabled one) is the row's only Tab stop.
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const items = itemsOf(bar);
    const enabled = items.filter((item) => !item.el.disabled);
    const stop = enabled.find((item) => item.key === activeKey) ?? enabled[0];
    for (const el of bar.querySelectorAll<HTMLButtonElement>('[inert] button')) el.tabIndex = -1;
    for (const item of items) {
      item.el.tabIndex = item === stop ? 0 : -1;
      // React Aria's Button passes no aria-keyshortcuts through: set it here from the shortcut it carries.
      const keys = item.el.dataset['keys'];
      if (keys) item.el.setAttribute('aria-keyshortcuts', keys);
    }
  });

  // The visible tooltip describes its button (DEVCR-M3-14 NIT 1): the name stays `aria-label`, the text with the shortcut
  // is the description. React Aria's Button passes no aria-describedby through, so it is set on the element.
  useEffect(() => {
    const owner = tip?.owner;
    if (!owner) return;
    owner.setAttribute('aria-describedby', tipId);
    return () => owner.removeAttribute('aria-describedby');
  }, [tip, tipId]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') setTip(null);
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const items = itemsOf(event.currentTarget)
      .map((item) => item.el)
      .filter((el) => !el.disabled);
    const at = items.findIndex((el) => el === document.activeElement);
    if (at < 0 || items.length === 0) return;
    event.preventDefault();
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (at + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
    items[next]!.focus();
  };

  const showTip = (target: HTMLElement) => {
    const el = target.closest<HTMLElement>('[data-tip]');
    const frame = frameRef.current;
    if (!el || !frame) return setTip(null);
    const box = el.getBoundingClientRect();
    const around = frame.getBoundingClientRect();
    const centre = box.left + box.width / 2 - around.left;
    const align = centre < 100 ? 'start' : centre > around.width - 100 ? 'end' : 'center';
    setTip({
      text: el.dataset['tip'] ?? '',
      owner: el,
      align,
      x: align === 'center' ? centre : 0,
      y: box.bottom - around.top,
    });
  };
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const key = itemsOf(event.currentTarget).find((item) => item.el === target)?.key;
    if (key) setActiveKey(key);
    // A tooltip for the keyboard user, not for a press that happens to focus the button.
    const keyboard =
      typeof CSS === 'undefined' || !CSS.supports('selector(:focus-visible)') || target.matches(':focus-visible');
    if (keyboard) showTip(target);
  };
  const onMouseOver = (event: MouseEvent<HTMLDivElement>) => showTip(event.target as HTMLElement);

  const label = (item: { label: string; pressed?: boolean | undefined }) =>
    item.pressed ? `${item.label} (${t('editor.toolbar.on')})` : item.label;
  const actions = (items: ToolbarMenuItem[]): MenuAction[] =>
    items
      .filter((item) => !item.hidden)
      .map((item) => ({
        id: item.id,
        // The shortcut is part of the visible label and so of the name (like the icons' tooltips): a separate hint
        // next to the label would make the name differ from the visible text (axe label-content-name-mismatch).
        label: item.shortcut ? `${label(item)} (${shortcutText(item.shortcut)})` : label(item),
        isDisabled: !ready || item.disabled === true,
      }));
  const menu = (items: ToolbarMenuItem[]) => (id: string | number) => items.find((item) => item.id === id)?.onPress();

  const leaving = new Set(
    [...tools]
      .sort((a, b) => leaveRank(a.id) - leaveRank(b.id))
      .slice(0, tools.length - shown)
      .map((tool) => tool.id),
  );
  const rowTools = tools.filter((tool) => !leaving.has(tool.id));
  const overflow = [
    ...(tableFolded ? tableItems.filter((item) => !item.hidden) : []),
    ...tools
      .filter((tool) => leaving.has(tool.id))
      .map<ToolbarMenuItem>((tool) => ({
        id: tool.id,
        label: tool.label,
        pressed: tool.pressed === true,
        disabled: tool.disabled === true,
        onPress: tool.onPress,
      })),
  ];

  /** A divider before every group but the first that shows something. */
  const parts: ReactNode[] = [];
  const push = (node: ReactNode) => {
    if (node) parts.push(node);
  };
  let dividers = 0;
  const divider = () =>
    parts.length === 0 ? null : (
      <span key={`divider${dividers++}`} role="separator" aria-orientation="vertical" className="mish-editor-divider" />
    );
  const toolButton = (tool: ToolbarTool) => {
    const tipText = tool.shortcut ? `${tool.label} (${shortcutText(tool.shortcut)})` : tool.label;
    return (
      <Button
        key={tool.id}
        variant="quiet"
        className="mish-editor-tool"
        data-tool-item={tool.id}
        data-tip={tipText}
        aria-label={tool.label}
        {...(tool.pressed === undefined ? {} : { 'aria-pressed': tool.pressed })}
        {...(tool.shortcut ? { 'data-keys': ariaShortcut(tool.shortcut) } : {})}
        isDisabled={!ready || tool.disabled === true}
        onPress={tool.onPress}
      >
        <ToolbarIcon name={tool.icon} />
      </Button>
    );
  };
  /** Without items the button only keeps its room, unseen and out of reach: the row does not move when they come. */
  const menuButton = (id: string, text: string, items: ToolbarMenuItem[], reserved = false) => (
    <span
      key={id}
      className="mish-editor-menu"
      data-tool-wrap={id}
      inert={reserved}
      aria-hidden={reserved || undefined}
    >
      <ToolbarMenu variant="quiet" items={actions(items)} onAction={menu(items)}>
        {text}
      </ToolbarMenu>
    </span>
  );

  for (const group of GROUPS) {
    const inGroup = rowTools.filter((tool) => tool.group === group);
    if (inGroup.length > 0) {
      push(divider());
      push(
        <span key={group} className="mish-editor-group">
          {inGroup.map(toolButton)}
        </span>,
      );
    }
    if (group === SELECT_AFTER) {
      push(divider());
      push(
        <select
          key="blockType"
          className="mish-editor-select"
          data-tool-item="blockType"
          aria-label={t('editor.toolbar.blockType')}
          value={blockType.value}
          disabled={!ready}
          onChange={(event) => blockType.onChange(event.currentTarget.value)}
        >
          {blockType.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.text}
            </option>
          ))}
        </select>,
      );
    }
  }
  push(divider());
  push(menuButton('insert', t('editor.toolbar.insert'), insertItems));
  if (!tableFolded) push(menuButton('tableTools', t('editor.toolbar.tableTools'), tableItems, !hasTableMenu));
  if (tableFolded || overflow.length > 0)
    push(menuButton('more', t('editor.toolbar.more'), overflow, overflow.length === 0));

  return (
    <div ref={frameRef} className="mish-editor-bar">
      <div
        ref={barRef}
        role="toolbar"
        aria-label={t('editor.toolbar.label')}
        className="mish-editor-toolbar"
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onBlur={() => setTip(null)}
        onMouseOver={onMouseOver}
        onMouseLeave={() => setTip(null)}
        onClickCapture={() => setTip(null)}
      >
        {parts}
      </div>
      {tip ? (
        <div
          id={tipId}
          role="tooltip"
          className="mish-editor-tip"
          data-align={tip.align}
          style={{ insetBlockStart: tip.y, ...(tip.align === 'center' ? { insetInlineStart: tip.x } : {}) }}
        >
          {tip.text}
        </div>
      ) : null}
    </div>
  );
}
