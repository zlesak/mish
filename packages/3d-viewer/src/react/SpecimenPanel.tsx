import { useId, useImperativeHandle, useRef, type KeyboardEvent, type Ref } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { BelowBar } from './BelowBar';
import { AreasContent, TextureContent, type SpecimenContentProps } from './SpecimenContent';
import { useSpecimenPanel } from './useSpecimenPanel';
import styles from './SpecimenPanel.module.css';

export interface SpecimenPanelHandle {
  /** After the selection was cleared: to the search of the areas, else to the button that shows it. */
  focusAreas(): boolean;
  /** An area was chosen: on a phone the panel closes, so the model shows. `true` when it did. */
  closeOnPhone(): boolean;
  /** Closes what is open, on any screen. `true` when something was. */
  close(): boolean;
  /** The panel or a part of it is open. */
  shown(): boolean;
  /** The focus is in the panel or on its button. */
  hasFocus(): boolean;
  /** It is to be open in this layout, whether there is room for it or not. */
  wanted(): boolean;
  /** The person opened or closed it; else it is as it was from the start. */
  touched(): boolean;
  /** It closed itself on a phone, though the person left it open, and they have not chosen since. */
  tucked(): boolean;
  /** Closes it also where it is only set aside for lack of room. */
  drop(): void;
}

export interface SpecimenPanelProps extends SpecimenContentProps {
  /** The chosen area: the button says its name, beside its colour. */
  selected?: { name: string; color: string } | undefined;
  /** The name of the shown texture: the button says it while no area is chosen. */
  textureName?: string | undefined;
  /** Open from the start on a wide screen (the page of a model); a chapter starts closed. */
  openOnWide: boolean;
  /** The stage is wide enough for a panel open from the start; `null` until it was measured. */
  wide: boolean | null;
  /** The layout of a phone: the panel is below the model. */
  narrow: boolean;
  /** There is no room for it beside "Vzhled": closed for as long. */
  aside?: boolean;
  /** On a phone: where what is opened stands, after the bar. */
  below?: Element | null | undefined;
  /** The person opened (`true`) or closed it: what shares its place makes room. */
  onChoose?: (opened: boolean) => void;
  ref?: Ref<SpecimenPanelHandle>;
}

/**
 * "Textura a oblasti" (#668): the textures and the list of areas of a scene in one panel behind one button. The button
 * says what is chosen; what it is for is in its accessible name. Escape closes the panel before anything else does (the
 * full screen), and the focus goes back to the button.
 */
export function SpecimenPanel({
  selected,
  textureName,
  openOnWide,
  wide,
  narrow,
  aside = false,
  below,
  onChoose,
  texture,
  areas,
  noNamedAreas,
  ref,
}: SpecimenPanelProps) {
  const { t } = useTranslation('viewer');
  const id = useId();
  const hasAreas = !!areas || !!noNamedAreas;
  const panel = useSpecimenPanel(
    openOnWide,
    wide,
    narrow,
    () => !!document.activeElement?.closest(`[id="${id}-content"]`),
  );
  const wanted = panel.open || panel.tucked;
  const shown = panel.open && !aside;
  const root = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  const button = () => root.current?.querySelector<HTMLButtonElement>('[data-panel-toggle] button') ?? null;
  const shownSearch = () =>
    contentRef.current?.querySelector<HTMLInputElement>(':scope:not([hidden]) [data-area-search]') ?? null;

  useImperativeHandle(ref, () => ({
    focusAreas() {
      const target = shownSearch() ?? button();
      target?.focus();
      return !!target;
    },
    closeOnPhone() {
      if (!shown || !panel.narrow) return false;
      panel.tuck();
      return true;
    },
    close() {
      if (!shown) return false;
      panel.choose(false);
      return true;
    },
    shown: () => shown,
    hasFocus: () => [root, contentRef].some((part) => part.current?.contains(document.activeElement)),
    wanted: () => wanted,
    touched: () => panel.touched,
    tucked: () => panel.tucked,
    drop: () => panel.choose(false),
  }));

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !shown) return;
    // Taken: the same Escape must not also leave the full screen.
    event.preventDefault();
    const back = button();
    onChoose?.(false);
    panel.choose(false);
    back?.focus();
  };

  const purpose = texture && hasAreas ? t('panel.title') : texture ? t('textures.label') : t('areas.label');
  const value = selected?.name || textureName || t('areas.label');

  return (
    <div ref={root} className={styles.panel} data-testid="specimen-panel" data-specimen-panel="" onKeyDown={onKeyDown}>
      <div className={styles.toggles} data-panel-toggles="" data-callout-obstacle="">
        <span className={styles.toggleSlot} data-panel-toggle="panel">
          <Button
            variant="secondary"
            className={styles.toggle}
            // The visible text first (label in name), then what the button is for.
            aria-label={value === purpose ? value : t('panel.buttonName', { value, purpose })}
            aria-expanded={shown}
            aria-controls={`${id}-content`}
            onPress={() => {
              onChoose?.(!shown);
              panel.choose(!shown);
            }}
          >
            {selected ? (
              <span className={styles.swatch} style={{ backgroundColor: selected.color }} aria-hidden="true" />
            ) : null}
            <span className={styles.toggleText}>{value}</span>
            <ChevronDown
              className={styles.chevron}
              data-open={shown || undefined}
              aria-hidden="true"
              focusable="false"
            />
          </Button>
        </span>
      </div>
      {/* Mounted while closed: what was typed into the search stays. */}
      <BelowBar below={below}>
        <div
          id={`${id}-content`}
          ref={contentRef}
          data-panel-content=""
          className={styles.content}
          data-callout-obstacle=""
          hidden={!shown}
        >
          <div data-panel-section="texture">
            <TextureContent texture={texture} />
          </div>
          <div data-panel-section="areas" className={styles.areasSlot}>
            <AreasContent areas={areas} noNamedAreas={noNamedAreas} />
          </div>
        </div>
      </BelowBar>
    </div>
  );
}
