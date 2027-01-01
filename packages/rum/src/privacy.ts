/**
 * What may leave the browser in a RUM event (FE-07): closed formats only – the route template, never the real path;
 * the error class as an identifier; the release version – and an error text without personal data. Shared by the
 * collector (before sending) and the app (POST /api/rum validates and scrubs again, because the endpoint takes
 * requests from anyone, T-B1-06). Free text is the one open channel, so it is scrubbed; everything else is closed.
 */

/**
 * A static segment is lowercase words joined by single hyphens (`moje-studium`), at most 30 characters; a parameter
 * is `:name`. Digits, upper case, dots, underscores, double or edge hyphens are refused: digits are what makes IDs and
 * slugs risky (`/users/jan-novak2`, `/chapters/6650f1a2b3c4d`). The collector sends router templates anyway; this is
 * the server-side backstop (main's decision, W12 round 2b).
 */
const SEGMENT = '(?:(?=[a-z-]{1,30}(?:/|$))[a-z]+(?:-[a-z]+)*|:[a-z][a-zA-Z0-9]{0,30})';
const TEMPLATE = new RegExp(`^/(?:${SEGMENT}(?:/${SEGMENT})*)?$`);

/**
 * Release versions (R21): release-please semver (`1.4.0`, `2.0.0-rc.1`) or the release build's
 * `<yyyy.mm.dd>-<sha7>` with an optional `-dirty.<hhmmss>` (tools/mf-config release, W11).
 */
const RELEASE =
  /^(?:\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:rc|beta|alpha)\.\d{1,4})?|\d{4}\.\d{2}\.\d{2}-[0-9a-f]{7}(?:-dirty\.\d{6})?)$/;

/** An error class: an identifier, not dotted, without a long hex or digit run (which would be an id, not a class). */
const ERROR_TYPE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const ID_LIKE = /[0-9a-f]{12,}|\d{4,}/i;

/**
 * Who renders the route: the shell or one of the Module Federation remotes. A closed set (round 3); the remotes are
 * `remoteNames` of tools/mf-config, copied here because that module is Node-only, and privacy.test.ts checks the two
 * lists are equal. A new remote fails that test until it is added here.
 */
export const RUM_REMOTES = ['shell', 'models', 'chapters', 'quizzes', 'courses'] as const;
export type RumRemote = (typeof RUM_REMOTES)[number] | 'Other';

/** The remote if it is known, otherwise `Other` (never free text in `mish.rum.remote`). */
export function rumRemote(name: string): RumRemote {
  return (RUM_REMOTES as readonly string[]).includes(name) ? (name as RumRemote) : 'Other';
}

export const MAX_ROUTE_LENGTH = 120;
export const MAX_MESSAGE_LENGTH = 200;

/** `/chapters/:chapterId` yes; a full URL, query, fragment, slug or a path with a real ID no. */
export function isRouteTemplate(route: string): boolean {
  return route.length <= MAX_ROUTE_LENGTH && TEMPLATE.test(route);
}

export function isRelease(release: string): boolean {
  return RELEASE.test(release);
}

/** The code of a fault the application made itself (#993), as the page shows it: `3F9A-C21B`. */
export const FAULT_CODE = /^[0-9A-F]{4}-[0-9A-F]{4}$/;

/** The error class if it is a plain identifier, otherwise `Other` (never free text in `error.type`). */
export function errorType(name: string): string {
  return ERROR_TYPE.test(name) && !ID_LIKE.test(name) ? name : 'Other';
}

const URL_CHARS = `[^\\s"'<>]`;
const RULES: readonly (readonly [RegExp, string])[] = [
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, '[token]'],
  [/\b(Bearer|Basic)\s+\S+/gi, '$1 [token]'],
  // Credentials in a query pair written into the text (round 3, best effort); the rest of the query goes with them.
  [/\b(access_token|refresh_token|id_token|token|code|key|secret|password)=[^\s"'<>]*/gi, '$1=[redacted]'],
  [new RegExp(`\\b[a-z][a-z0-9+.-]*://${URL_CHARS}*`, 'gi'), '[url]'],
  [new RegExp(`(^|[\\s"'(=])/${URL_CHARS}*\\?${URL_CHARS}*`, 'g'), '$1[url]'],
  // Unicode letters (jiří.novák@příklad.cz) and the URL-encoded @ (%40).
  [/[\p{L}\p{N}._%+-]+(?:@|%40)[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu, '[email]'],
  [new RegExp(`(^|[\\s"'(=])/${URL_CHARS}+`, 'g'), '$1[path]'],
  [/\b[A-Za-z]:\\[^\s"'<>]*/g, '[path]'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[ip]'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[id]'],
  [/\b[0-9a-f]{16,}\b/gi, '[id]'],
  // Phone numbers: 9+ digits, optionally with a + and groups separated by spaces or dashes.
  [/(?:\+\d{1,3}[\s-]?)?\d{3}(?:[\s-]?\d{3}){2,3}\b/g, '[phone]'],
  [/\b\d{4,}\b/g, '[n]'],
];

/** Replaces tokens, URLs, paths, e-mails, phone numbers and identifiers with placeholders, cuts to 200 characters. */
export function scrubMessage(message: string): string {
  let out = message;
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
  return out.replace(/\s+/g, ' ').trim().slice(0, MAX_MESSAGE_LENGTH);
}
