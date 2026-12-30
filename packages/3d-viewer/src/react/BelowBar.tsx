import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

const boxless = () => {
  const box = document.createElement('div');
  box.style.display = 'contents';
  return box;
};

/**
 * What a button of the bar opens. On a phone it lies below the whole bar, so there it stands after the bar in the page
 * too (`below`): Tab goes through the buttons first and then into what they opened, as it is seen (#874). One node in
 * both places, so nothing in it is made anew; the keyboard it loses on the way is given back by `useStageLayout`.
 */
export function BelowBar({ below, children }: { below: Element | null | undefined; children: ReactNode }) {
  const homeRef = useRef<HTMLDivElement>(null);
  const [box] = useState(boxless);
  useLayoutEffect(() => {
    const to = below ?? homeRef.current;
    if (to && box.parentNode !== to) to.append(box);
  });
  return (
    <>
      {/* Before the portal, so what is in it finds itself on the page in its own effects. */}
      <div
        ref={(home) => {
          homeRef.current = home;
          if (home && !box.parentNode) home.append(box);
        }}
        style={{ display: 'contents' }}
      />
      {createPortal(children, box)}
    </>
  );
}
