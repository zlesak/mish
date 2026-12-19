/**
 * Defaults of the gap between two chips, of the margin between a chip and the canvas edge and of the length of the line
 * between a point and its chip, in CSS pixels (#286). The layer passes the sizes of the design tokens instead
 * (`--mish-space-*`). A module of their own: the layer (in the viewer's chunk) needs them, the layout itself is in the
 * callouts' on-demand chunk (#454).
 */
export const LABEL_GAP = 6;
export const LABEL_MARGIN = 8;
export const CALLOUT_REACH = 32;
