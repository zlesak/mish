// The one rule for safe links, used by the sanitizer, the schema, the renderer and, on its own (@mish/content/links),
// by whatever only needs to know whether a text is a safe link and must not load the rest of the package.

export const MAX_HREF_LENGTH = 2048;
const ALLOWED_SCHEMES = new Set(['http', 'https', 'mailto']);
// C0 controls, DEL and the Unicode line/paragraph separators: a browser drops tabs and newlines inside a URL
// (`java\tscript:` is `javascript:`), so a value carrying any of them is refused rather than cleaned.
// eslint-disable-next-line no-control-regex -- the control characters are exactly what this pattern looks for
const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]/;
const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):/;
/** A stand-in page address for resolving relative links (only the origin matters: `.invalid` never resolves). */
export const LINK_BASE = 'https://app.invalid/chapters/';
const BASE_ORIGIN = new URL(LINK_BASE).origin;

/** `new URL(value, LINK_BASE)` or null (not URL.parse/canParse: older browsers of the support matrix lack them). */
function parseUrl(value: string): URL | null {
  try {
    return new URL(value, LINK_BASE);
  } catch {
    return null;
  }
}

/**
 * Whether a kept href leaves the application's origin. Resolved like a browser does, so `//host`, `\\host`, `/\host`
 * and `http:host` all count as external (DEVCR NIT-1).
 */
export function isExternalHref(href: string): boolean {
  const url = parseUrl(href);
  return url !== null && (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== BASE_ORIGIN;
}

/**
 * The link target to keep, or `null` to drop the link (its text stays): only `http:`, `https:`, `mailto:` and
 * relative URLs that stay on the page's origin. Expects the attribute value already decoded (character references
 * resolved).
 */
export function safeHref(decoded: string): string | null {
  const value = decoded.trim();
  if (value === '' || value.length > MAX_HREF_LENGTH || CONTROL.test(value)) return null;
  // A value a URL parser cannot read (`//`, `//<x`) navigates nowhere: dropped rather than kept (DEVCR NIT-2).
  const url = parseUrl(value);
  if (!url) return null;
  const scheme = SCHEME.exec(value);
  if (scheme) return ALLOWED_SCHEMES.has(scheme[1]!.toLowerCase()) ? value : null;
  // No scheme before the first `/`, `?` or `#`: a relative URL. A colon later in the path cannot start a scheme.
  // Two slashes or backslashes in any mix (`//host`, `/\host`, `\\host`, `\/host`) start a host, not a path: such a
  // link has no scheme but leaves the origin, so it goes like a disallowed scheme (#373). The origin check covers the
  // same rule as a browser applies it; the prefix check also catches a host equal to the stand-in base.
  if (/^[/\\]{2}/.test(value) || url.origin !== BASE_ORIGIN) return null;
  return value;
}

/** A free text as a link out of the application (a source of a work, MOD-052): null = show it as text. */
export function externalHref(text: string): string | null {
  const href = safeHref(text);
  return href !== null && isExternalHref(href) ? href : null;
}
