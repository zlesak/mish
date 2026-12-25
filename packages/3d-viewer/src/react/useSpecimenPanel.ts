import { useState } from 'react';

interface Choice {
  narrow: boolean;
  /** The person opened or closed the panel: that holds in every layout. */
  touched: boolean;
  open: boolean;
  /** On a phone the panel closed itself, to show the model: still open for the person beside the model. */
  tucked?: boolean;
}

/**
 * Whether the panel "Textura a oblasti" is open (#668). Beside the model it is open from the start on a wide stage where
 * the host says so (the page of a model), else behind its button. On a phone it opens below the model and only what the
 * person opened. A turned or resized screen changes neither (#830): the start is decided once, and what the person chose
 * stays. The choice is not remembered beyond the page.
 */
export function useSpecimenPanel(
  openOnWide: boolean,
  /** Whether the stage is wide; `null` until it was measured. */
  wide: boolean | null,
  /** The layout of a phone, as the viewer lays the stage out: one source, so both change in one render. */
  narrow: boolean,
  /** Whether the focus is in the panel's content, read before the layout changes. */
  focusInside: () => boolean,
) {
  const [chosen, setChosen] = useState<Choice>({ narrow, touched: false, open: false });
  const [atStart, setAtStart] = useState<boolean | null>(null);
  if (atStart === null && wide !== null) setAtStart(openOnWide && wide && !narrow);
  if (chosen.narrow !== narrow) {
    setChosen(focusInside() ? { narrow, touched: true, open: true } : { ...chosen, narrow });
  }
  const chosenOpen = chosen.touched && chosen.open;
  const open = narrow ? chosenOpen && !chosen.tucked : chosen.touched ? chosen.open : !!atStart;
  return {
    narrow,
    /** The person opened or closed it. */
    touched: chosen.touched,
    open,
    /** The panel closed itself on a phone, and the person has not chosen since. */
    tucked: !!chosen.tucked,
    /** The person opened or closed it. */
    choose(next: boolean) {
      setChosen({ ...chosen, touched: true, open: next, tucked: false });
    },
    /** Closes it on a phone, without it being the person's choice. */
    tuck() {
      setChosen({ ...chosen, tucked: true });
    },
  };
}
