import { useState } from 'react';

export type SpecimenSection = 'texture' | 'areas';

interface Choice {
  narrow: boolean;
  wide: boolean;
  /** The user chose: the width of the stage no longer decides. */
  touched: boolean;
  open: boolean;
  section: SpecimenSection | null;
}

/**
 * What of the panel "Textura a oblasti" is open (#668). Beside the model it is one panel: open from the start on a wide
 * stage where the host says so (the page of a model), else behind its button. On a phone it is a bar of two buttons
 * below the model, one of the two parts open at a time, none from the start. The choice is not remembered, and crossing
 * the phone's width starts again. A change of the layout never hides the part that has the focus.
 */
export function useSpecimenPanel(
  openOnWide: boolean,
  wide: boolean,
  /** The layout of a phone, as the viewer lays the stage out: one source, so both change in one render. */
  narrow: boolean,
  /** The part that has the focus, read before the layout changes. */
  focusedSection: () => SpecimenSection | null,
) {
  const [chosen, setChosen] = useState<Choice>({
    narrow,
    wide,
    touched: false,
    open: false,
    section: null,
  });
  if (chosen.narrow !== narrow || chosen.wide !== wide) {
    const focused = focusedSection();
    if (focused) setChosen({ narrow, wide, touched: true, open: true, section: narrow ? focused : null });
    else if (chosen.narrow !== narrow) setChosen({ narrow, wide, touched: false, open: false, section: null });
    else setChosen({ ...chosen, wide });
  }
  const open = chosen.touched ? chosen.open : openOnWide && wide;
  return {
    narrow,
    /** The one panel beside the model is open. */
    open: !narrow && open,
    /** The part open below the model on a phone. */
    section: narrow ? chosen.section : null,
    toggle() {
      setChosen({ ...chosen, touched: true, open: !open });
    },
    toggleSection(section: SpecimenSection) {
      setChosen({ ...chosen, section: chosen.section === section ? null : section });
    },
    close() {
      setChosen({ ...chosen, touched: true, open: false, section: null });
    },
  };
}
