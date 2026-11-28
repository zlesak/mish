// The route table of an app comes from its route list (W14, DEVCR-V5 r2-1): every `<Route path>` the app renders is
// an expression the e2e sweep can see (apps/shell/src/paths.ts, apps/<remote>/src/routes.ts), never a literal that no
// list declares and nothing links to. Allowed without a list: index and layout routes (no path) and the catch-all "*".

/** Matches `path=` of a JSX `<Route …>` element: a string, a template literal in braces, or a braced expression. */
const ROUTE_PATH = /<Route\b[^>]*?\bpath=("[^"]*"|\{`[^`]*`\}|\{[^}]*\})/gs;

/** The `path=` attributes of the source's `<Route>` elements that are neither "*" nor an allowed expression. */
export function routeTableProblems(source: string, allowed: readonly RegExp[]): string[] {
  const problems: string[] = [];
  for (const [, value] of source.matchAll(ROUTE_PATH)) {
    if (value === undefined || value === '"*"') continue;
    const expression = value.startsWith('{') ? value.slice(1, -1).trim() : undefined;
    if (expression !== undefined && allowed.some((pattern) => pattern.test(expression))) continue;
    problems.push(`path=${value}`);
  }
  return problems;
}
