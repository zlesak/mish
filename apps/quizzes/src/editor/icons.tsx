// The arrows of the move buttons and the cross of removing a row (icon-only buttons: their name is the aria-label). Decorative for assistive tech.
const props = {
  viewBox: '0 0 24 24',
  width: 20,
  height: 20,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: false,
} as const;

export const ArrowUp = () => (
  <svg {...props}>
    <path d="M12 19V5M5 12l7-7 7 7" />
  </svg>
);

export const ArrowDown = () => (
  <svg {...props}>
    <path d="M12 5v14M5 12l7 7 7-7" />
  </svg>
);

export const Cross = () => (
  <svg {...props}>
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);
