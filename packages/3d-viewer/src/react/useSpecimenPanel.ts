import { useState } from 'react';
import { NARROW, useMediaQuery, WIDE } from './useMediaQuery';

export type SpecimenSection = 'texture' | 'areas';

/**
 * What of the panel "Textura a oblasti" is open (#668). Beside the model it is one panel: open from the start on a wide
 * screen where the host says so (the page of a model), else behind its button. On a phone it is a bar of two buttons
 * below the model, one of the two parts open at a time, none from the start. The choice is not remembered, and crossing
 * the phone's width starts again.
 */
export function useSpecimenPanel(openOnWide: boolean) {
  const narrow = useMediaQuery(NARROW);
  const wide = useMediaQuery(WIDE, true);
  const [chosen, setChosen] = useState<{ narrow: boolean; open: boolean; section: SpecimenSection | null }>({
    narrow,
    open: false,
    section: null,
  });
  const [touched, setTouched] = useState(false);
  if (chosen.narrow !== narrow) {
    setChosen({ narrow, open: false, section: null });
    setTouched(false);
  }
  const open = touched ? chosen.open : openOnWide && wide;
  return {
    narrow,
    /** The one panel beside the model is open. */
    open: !narrow && open,
    /** The part open below the model on a phone. */
    section: narrow ? chosen.section : null,
    toggle() {
      setTouched(true);
      setChosen({ ...chosen, open: !open });
    },
    toggleSection(section: SpecimenSection) {
      setChosen({ ...chosen, section: chosen.section === section ? null : section });
    },
    close() {
      setTouched(true);
      setChosen({ ...chosen, open: false, section: null });
    },
  };
}
