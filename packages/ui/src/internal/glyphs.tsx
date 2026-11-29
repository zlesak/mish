// Icons used only by some components (filter bar, upload). Separate constants, not entries of the `Icon` map, so
// the chunks of components that do not use them stay as small as before (every chunk carries its own copy of the
// map). Drawn into `SvgIcon`.

export const filterGlyph = <path d="M4 6h16M7 12h10M10 18h4" />;

/** In progress (upload, virus check): an open circle with an arrow, static (nothing to reduce for reduced motion). */
export const pendingGlyph = (
  <>
    <path d="M20 12a8 8 0 1 1-2.34-5.66" />
    <path d="M20 4v5h-5" />
  </>
);

export const uploadGlyph = (
  <>
    <path d="M12 16V4M7 9l5-5 5 5" />
    <path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
  </>
);
