import { useLayoutEffect, useRef, useState } from 'react';
import type { AppearancePanelHandle } from './AppearancePanel';
import { railHoldsBoth, stageIsWide, useRailRoom } from './railRoom';
import type { SpecimenPanelHandle } from './SpecimenPanel';
import { NARROW, useMediaQuery } from './useMediaQuery';

/** The room of the stage's left rail: the panel "Textura a oblasti" and "Vzhled", beside the model or below it. */
export function useStageLayout() {
  const panelRef = useRef<SpecimenPanelHandle>(null);
  const narrow = useMediaQuery(NARROW);
  const railRef = useRef<HTMLDivElement>(null);
  const appearanceRef = useRef<AppearancePanelHandle>(null);
  const [stageWide, setStageWide] = useState(() => typeof ResizeObserver === 'undefined');
  /** Whether the panel and an open "Vzhled" may stay open together: never on a phone, else by the rail's height. */
  const holdsBoth = () => !narrow && (!railRef.current || railHoldsBoth(railRef.current));
  useRailRoom(railRef, narrow, (stage) => {
    setStageWide(stageIsWide(stage));
    // The stage shrank under the two: one of them goes, never the one with the focus.
    if (narrow || !appearanceRef.current?.isOpen() || !panelRef.current?.shown() || holdsBoth()) return;
    if (appearanceRef.current.hasFocus()) panelRef.current.close();
    else appearanceRef.current.close();
  });
  // Crossing the phone's width moves and swaps parts of the stage: what had the focus keeps it (read before the commit).
  const [laidOut, setLaidOut] = useState<{ narrow: boolean; focus: Element | null }>({ narrow, focus: null });
  if (laidOut.narrow !== narrow) setLaidOut({ narrow, focus: document.activeElement });
  useLayoutEffect(() => {
    const focus = laidOut.focus as HTMLElement | null;
    if (!focus || focus === document.body || !railRef.current || document.activeElement === focus) return;
    if (focus.isConnected && !focus.closest('[hidden]')) focus.focus({ preventScroll: true });
    else {
      railRef.current.querySelector<HTMLElement>('[data-panel-toggle] button')?.focus({ preventScroll: true });
    }
  }, [laidOut]);
  // Both may be open beside the model; below it, on a phone, only one of them stays: a part of the panel is open there
  // only with the focus in it.
  useLayoutEffect(() => {
    const appearance = appearanceRef.current;
    if (!laidOut.focus || !narrow || !appearance?.isOpen() || !panelRef.current?.shown()) return;
    appearance.close();
  }, [laidOut, narrow]);

  /** The panel opened: "Vzhled" makes room where the two do not fit. */
  const onPanelShown = () => {
    if (appearanceRef.current?.isOpen() && !holdsBoth()) appearanceRef.current.close();
  };
  const onAppearanceOpen = () => {
    if (!holdsBoth()) panelRef.current?.close();
  };

  return { railRef, panelRef, appearanceRef, narrow, stageWide, onPanelShown, onAppearanceOpen };
}
