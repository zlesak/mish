// Security headers of every app response (#94, T-B2 threat model): the production CSP with frame-ancestors 'none'
// everywhere except the sign-in callback page and its script, which the app frames itself for the hidden session
// restore (@mish/auth, R16) and therefore carry frame-ancestors 'self'. The values come from infra/nginx; this is the
// rule the browser-facing result has to follow, whatever nginx file it comes from. HTML documents may also carry
// script-src 'wasm-unsafe-eval' (Meshopt decoder of converted models, M2-12), nothing else may.

/** The one path family that may be framed (by the app's own origin only). */
export const AUTH_CALLBACK = /^\/auth-callback\.(html|js)$/;

/** Directive name → sources, from a Content-Security-Policy value. */
export function cspDirectives(policy: string): Map<string, string[]> {
  const directives = new Map<string, string[]>();
  for (const part of policy.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) directives.set(name.toLowerCase(), sources);
  }
  return directives;
}

/** Problems of one response's headers (lower-case names, as Playwright reports them); [] = fine. */
export function securityHeaderProblems(path: string, headers: Record<string, string>): string[] {
  const problems: string[] = [];
  const framed = AUTH_CALLBACK.test(path);
  const csp = headers['content-security-policy'];
  if (!csp) {
    problems.push(`${path}: no Content-Security-Policy`);
  } else {
    const directives = cspDirectives(csp);
    const ancestors = directives.get('frame-ancestors');
    const expected = framed ? "'self'" : "'none'";
    if (!ancestors) problems.push(`${path}: CSP has no frame-ancestors`);
    else if (ancestors.join(' ') !== expected)
      problems.push(`${path}: frame-ancestors ${ancestors.join(' ')}, expected ${expected}`);
    const scripts = directives.get('script-src') ?? directives.get('default-src') ?? [];
    for (const unsafe of ["'unsafe-inline'", "'unsafe-eval'", '*'])
      if (scripts.includes(unsafe)) problems.push(`${path}: script-src allows ${unsafe}`);
    // M2-12: only HTML documents may compile WebAssembly (the Meshopt decoder runs in the page); scripts, styles and
    // the API keep the plain page policy (infra/nginx/snippets/headers-document.conf vs headers-page.conf).
    if (scripts.includes("'wasm-unsafe-eval'") && !/^text\/html\b/.test(headers['content-type'] ?? ''))
      problems.push(`${path}: script-src allows 'wasm-unsafe-eval' outside an HTML document`);
    if (directives.get('object-src')?.join(' ') !== "'none'" && directives.get('default-src')?.join(' ') !== "'none'")
      problems.push(`${path}: CSP has no object-src 'none'`);
  }
  const frameOptions = framed ? 'SAMEORIGIN' : 'DENY';
  if (headers['x-frame-options'] !== frameOptions)
    problems.push(`${path}: X-Frame-Options ${headers['x-frame-options'] ?? 'missing'}, expected ${frameOptions}`);
  if (!/max-age=\d{7,}/.test(headers['strict-transport-security'] ?? ''))
    problems.push(`${path}: no Strict-Transport-Security`);
  if (headers['x-content-type-options'] !== 'nosniff')
    problems.push(
      `${path}: X-Content-Type-Options ${headers['x-content-type-options'] ?? 'missing'}, expected nosniff`,
    );
  const referrer = headers['referrer-policy'];
  if (referrer !== 'strict-origin-when-cross-origin')
    problems.push(`${path}: Referrer-Policy ${referrer ?? 'missing'}, expected strict-origin-when-cross-origin`);
  const permissions = headers['permissions-policy'];
  if (!permissions) problems.push(`${path}: Permissions-Policy missing`);
  else
    for (const feature of ['camera', 'microphone'])
      if (!new RegExp(`(^|,)\\s*${feature}=\\(\\)`).test(permissions))
        problems.push(`${path}: Permissions-Policy does not disable ${feature}=()`);
  return problems;
}
