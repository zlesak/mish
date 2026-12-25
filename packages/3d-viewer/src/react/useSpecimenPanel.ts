import { useState } from 'react';

export type SpecimenSection = 'texture' | 'areas';

interface Choice {
  narrow: boolean;
  /** The person opened or closed the panel: that holds in every layout. */
  touched: boolean;
  open: boolean;
  /** The part of the panel used last: what a phone shows of an open panel. */
  section: SpecimenSection | null;
  /** On a phone the panel closed itself, to show the model: still open for the person beside the model. */
  tucked?: boolean;
}

/**
 * What of the panel "Textura a oblasti" is open (#668). Beside the model it is one panel: open from the start on a wide
 * stage where the host says so (the page of a model), else behind its button. On a phone it is a bar of two buttons
 * below the model, one of the two parts open at a time, and only what the person opened. A turned or resized screen
 * changes neither (#830): the start is decided once, and what the person chose stays. The choice is not remembered
 * beyond the page.
 */
export function useSpecimenPanel(
  openOnWide: boolean,
  /** Whether the stage is wide; `null` until it was measured. */
  wide: boolean | null,
  /** The layout of a phone, as the viewer lays the stage out: one source, so both change in one render. */
  narrow: boolean,
  /** The part that has the focus, read before the layout changes. */
  focusedSection: () => SpecimenSection | null,
  /** The part a phone shows of a panel opened beside the model. */
  first: SpecimenSection,
) {
  const [chosen, setChosen] = useState<Choice>({ narrow, touched: false, open: false, section: null });
  const [atStart, setAtStart] = useState<boolean | null>(null);
  if (atStart === null && wide !== null) setAtStart(openOnWide && wide && !narrow);
  if (chosen.narrow !== narrow) {
    const focused = focusedSection();
    setChosen(focused ? { narrow, touched: true, open: true, section: focused } : { ...chosen, narrow });
  }
  const open = !narrow && (chosen.touched ? chosen.open : !!atStart);
  const kept = narrow && chosen.touched && chosen.open;
  const section = kept && !chosen.tucked ? (chosen.section ?? first) : null;
  return {
    narrow,
    /** The person opened or closed it. */
    touched: chosen.touched,
    /** The one panel beside the model is open. */
    open,
    /** The part open below the model on a phone. */
    section,
    /** The panel closed itself on a phone, and the person has not chosen since. */
    tucked: !!chosen.tucked,
    /** The person opened or closed it; on a phone, the part of it. */
    choose(next: boolean, part: SpecimenSection | null = chosen.section) {
      setChosen({ ...chosen, touched: true, open: next, section: part, tucked: false });
    },
    /** Closes the part a phone shows, without it being the person's choice. */
    tuck() {
      setChosen({ ...chosen, tucked: true });
    },
  };
}
