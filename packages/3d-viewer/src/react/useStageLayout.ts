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
  const [stageWide, setStageWide] = useState<boolean | null>(() =>
    typeof ResizeObserver === 'undefined' ? true : null,
  );
  // The one of the two there is no room for: closed on the screen, still open for the person (#830).
  const [aside, setAside] = useState<'panel' | 'appearance' | null>(null);
  /** Whether the panel and an open "Vzhled" may stay open together: never on a phone, else by the rail's height. */
  const holdsBoth = () => !narrow && (!railRef.current || railHoldsBoth(railRef.current));
  /** Where both are to be open and do not fit: the one with the focus stays, else the one the person opened. */
  const makeRoom = () => {
    const appearance = appearanceRef.current;
    const panel = panelRef.current;
    if (!appearance?.wanted() || !panel?.wanted()) return setAside(null);
    // A panel that closed itself on a phone gives way to "Vzhled": there it shows nothing, and where only one of them
    // fits, what the person saw on the phone stays.
    const tucked = panel.tucked();
    if (narrow && tucked) return setAside(null);
    // A hidden stage (its rail has no height; a phone's rail never has a box) says nothing about the room: as it was.
    const hidden = !narrow && railRef.current?.getBoundingClientRect().height === 0;
    if (!hidden && holdsBoth()) return setAside(null);
    setAside((known) => {
      if (tucked && !hidden) return 'panel';
      if (known || hidden) return known;
      if (appearance.hasFocus()) return 'panel';
      return panel.hasFocus() || panel.touched() ? 'appearance' : 'panel';
    });
  };
  // Crossing the phone's width moves and swaps parts of the stage: what had the focus keeps it (read before the commit).
  const [laidOut, setLaidOut] = useState<{ narrow: boolean; focus: Element | null }>({ narrow, focus: null });
  if (laidOut.narrow !== narrow) setLaidOut({ narrow, focus: document.activeElement });
  // The part of a phone's bar the focus was on last: the wider layout has one button for both.
  const sectionRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const focus = laidOut.focus as HTMLElement | null;
    if (!focus || focus === document.body || !railRef.current || document.activeElement === focus) return;
    const part = focus.closest('[data-panel-toggle]')?.getAttribute('data-panel-toggle');
    if (part && part !== 'panel') sectionRef.current = part;
    if (focus.isConnected && !focus.closest('[hidden]')) focus.focus({ preventScroll: true });
    else {
      const rail = railRef.current;
      const toggle =
        rail.querySelector<HTMLElement>(`[data-panel-toggle="${sectionRef.current}"] button`) ??
        rail.querySelector<HTMLElement>('[data-panel-toggle] button');
      toggle?.focus({ preventScroll: true });
    }
  }, [laidOut]);
  // Read once the focus is where it stays.
  useLayoutEffect(() => {
    if (laidOut.focus) makeRoom();
    // Only a change of the layout: the stage's size is heard below.
    // eslint-disable-next-line react-hooks/exhaustive-deps, @eslint-react/exhaustive-deps
  }, [laidOut]);
  useRailRoom(railRef, narrow, (stage) => {
    setStageWide(stageIsWide(stage));
    makeRoom();
  });

  /**
   * The person opened or closed one of the two. The other one closes where the two do not fit; one that was set aside
   * stays closed, so that a later turn opens nothing by itself.
   */
  const choose = (which: 'panel' | 'appearance', opened: boolean) => {
    const other = which === 'panel' ? appearanceRef.current : panelRef.current;
    if (aside && aside !== which) other?.drop();
    else if (opened && !holdsBoth()) other?.close();
    setAside(null);
  };

  return { railRef, panelRef, appearanceRef, narrow, stageWide, aside, choose };
}
