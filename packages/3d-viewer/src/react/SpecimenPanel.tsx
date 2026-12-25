import { useId, useImperativeHandle, useRef, type KeyboardEvent, type Ref } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { AreasContent, TextureContent, type SpecimenContentProps } from './SpecimenContent';
import { useSpecimenPanel, type SpecimenSection } from './useSpecimenPanel';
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
  /** Open from the start on a wide screen (the page of a model); a chapter starts closed. */
  openOnWide: boolean;
  /** The stage is wide enough for a panel open from the start; `null` until it was measured. */
  wide: boolean | null;
  /** The layout of a phone: the panel is a bar below the model. */
  narrow: boolean;
  /** There is no room for it beside "Vzhled": closed for as long. */
  aside?: boolean;
  /** The person opened (`true`) or closed it: what shares its place makes room. */
  onChoose?: (opened: boolean) => void;
  ref?: Ref<SpecimenPanelHandle>;
}

/**
 * "Textura a oblasti" (#668): the texture field and the list of areas of a scene in one panel, behind one button beside
 * the model and behind two buttons below it on a phone. Escape closes it before anything else does (the full screen),
 * and the focus goes back to the button.
 */
export function SpecimenPanel({
  openOnWide,
  wide,
  narrow,
  aside = false,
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
    () => {
      const part = document.activeElement?.closest(`[id="${id}-content"] [data-panel-section]`);
      return (part?.getAttribute('data-panel-section') as SpecimenSection | undefined) ?? null;
    },
    hasAreas ? 'areas' : 'texture',
  );
  const wanted = panel.open || !!panel.section || panel.tucked;
  const open = panel.open && !aside;
  const section = aside ? null : panel.section;
  const shown = open || !!section;
  const root = useRef<HTMLDivElement>(null);

  const button = (part: SpecimenSection | 'panel') =>
    root.current?.querySelector<HTMLButtonElement>(`[data-panel-toggle="${part}"] button`) ?? null;
  const shownSearch = () =>
    root.current?.querySelector<HTMLInputElement>(
      '[data-panel-content]:not([hidden]) [data-panel-section]:not([hidden]) [data-area-search]',
    ) ?? null;

  useImperativeHandle(ref, () => ({
    focusAreas() {
      const target = shownSearch() ?? button(panel.narrow ? 'areas' : 'panel');
      target?.focus();
      return !!target;
    },
    closeOnPhone() {
      if (!section) return false;
      panel.tuck();
      return true;
    },
    close() {
      if (!shown) return false;
      panel.choose(false);
      return true;
    },
    shown: () => shown,
    hasFocus: () => !!root.current?.contains(document.activeElement),
    wanted: () => wanted,
    touched: () => panel.touched,
    tucked: () => panel.tucked,
    drop: () => panel.choose(false),
  }));

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !shown) return;
    // Taken: the same Escape must not also leave the full screen.
    event.preventDefault();
    const back = button(section ?? 'panel');
    onChoose?.(false);
    panel.choose(false);
    back?.focus();
  };

  const toggle = (part: SpecimenSection | 'panel', label: string, expanded: boolean, onPress: () => void) => (
    <span key={part} className={styles.toggleSlot} data-panel-toggle={part}>
      <Button
        variant="secondary"
        className={styles.toggle}
        aria-expanded={expanded}
        aria-controls={`${id}-content`}
        onPress={onPress}
      >
        <span className={styles.toggleText}>{label}</span>
        <ChevronDown
          className={styles.chevron}
          data-open={expanded || undefined}
          aria-hidden="true"
          focusable="false"
        />
      </Button>
    </span>
  );

  const wideLabel = texture && hasAreas ? t('panel.title') : texture ? t('textures.label') : t('areas.label');
  const shownTexture = texture?.choices.find((choice) => choice.id === texture.activeId);

  const choose = (next: boolean, part?: SpecimenSection) => {
    onChoose?.(next);
    panel.choose(next, part);
  };
  const chooseSection = (part: SpecimenSection) => choose(section !== part, part);

  // One button on a wider screen; on a phone one for each section, under the model.
  const buttons = !panel.narrow
    ? toggle('panel', wideLabel, open, () => choose(!open))
    : [
        texture
          ? toggle('texture', t('panel.textureValue', { name: shownTexture?.label ?? '' }), section === 'texture', () =>
              chooseSection('texture'),
            )
          : null,
        hasAreas
          ? toggle(
              'areas',
              areas ? t('panel.areasValue', { count: areas.areas.length }) : t('areas.label'),
              section === 'areas',
              () => chooseSection('areas'),
            )
          : null,
      ];

  return (
    <div ref={root} className={styles.panel} data-testid="specimen-panel" data-specimen-panel="" onKeyDown={onKeyDown}>
      <div className={styles.toggles} data-panel-toggles="" data-callout-obstacle="">
        {buttons}
      </div>
      {/* Mounted while closed: what was typed into the search stays. */}
      <div
        id={`${id}-content`}
        data-panel-content=""
        className={styles.content}
        data-callout-obstacle=""
        hidden={panel.narrow ? !section : !open}
      >
        <div data-panel-section="texture" hidden={panel.narrow && section !== 'texture'}>
          <TextureContent texture={texture} />
        </div>
        <div data-panel-section="areas" className={styles.areasSlot} hidden={panel.narrow && section !== 'areas'}>
          <AreasContent areas={areas} noNamedAreas={noNamedAreas} />
        </div>
      </div>
    </div>
  );
}
