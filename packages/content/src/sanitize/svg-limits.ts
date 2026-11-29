// Limits shared by the browser's cheap SVG check (url.ts, core) and the server's whitelist (svg.ts, schema entry),
// in a file of their own so the core does not pull the whitelist in (DEVCR-M2-11 F7).

/** Largest SVG kept in a chapter (decoded bytes); Moodle diagrams are far smaller (orchestrator decision D2). */
export const MAX_SVG_BYTES = 512 * 1024;
/** Every SVG `sanitizeSvg` writes starts with exactly this. */
export const CANONICAL_SVG_PREFIX = '<svg xmlns="http://www.w3.org/2000/svg"';
