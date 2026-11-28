/**
 * Paths of the shell's own pages (the remotes' base paths are in remotes.ts, their routes in each remote's routes.ts).
 * App.tsx renders exactly these; the e2e route sweep visits each of them (W14, e2e/lib/route-list.ts), so a new shell
 * page is added here.
 */
export const paths = {
  landing: '/',
  info: '/informace',
  signIn: '/prihlaseni',
} as const;
