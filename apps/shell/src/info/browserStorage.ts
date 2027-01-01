/**
 * Everything the application keeps in or about the browser, and what the browser sends by itself, in the groups of the
 * section "Cookies" of the information page (its texts: `info:storage.<group>`), which shows these names in small print.
 * tools/guards/tests/browser-storage.test.ts compares the list with the sources: a new key, store or cookie goes here
 * and into the text of its group; one that is gone leaves both. `*` stands for the rest of a name.
 */
export const BROWSER_STORAGE = {
  /**
   * The sign-in server's (Keycloak) on this site: its cookies, path /auth, and the entry its account page keeps in
   * localStorage while it signs in. The application itself sets no cookie.
   */
  signIn: [
    'AUTH_SESSION_ID',
    'KC_AUTH_SESSION_HASH',
    'KC_RESTART',
    'KEYCLOAK_IDENTITY',
    'KEYCLOAK_SESSION',
    'KEYCLOAK_LOCALE',
    'kc-callback-*',
  ],
  /** sessionStorage. */
  tab: ['mish.place', 'mish.course-context', 'mish.signed-out', 'mish.probe', 'oidc.*'],
  /** localStorage. */
  settings: [
    'mish.theme',
    'mish.language',
    'mish.cookies-ack',
    'mish.models.scope',
    'mish.chapters.scope',
    'mish.quizzes.scope',
    'mish.courses.scope',
    'mish.viewer.callouts',
    'mish.viewer.parts-texture',
    'mish.panel.width',
    'mish.chapters.editorByPart',
    'mish.quizzes.editorWhole',
    'mish.tour-seen.*',
    'mish.data-notice.*',
  ],
  /** IndexedDB; the sign-out deletes them (@mish/auth LOCAL_DATABASES). */
  work: ['mish-attempts', 'mish-drafts'],
  /** The HTTP cache: files answered with a long `Cache-Control` (apps/api, infra/nginx). It has no names. */
  files: [],
  /** Sent without the user doing anything (@mish/rum). */
  measuring: ['/api/rum'],
} as const satisfies Record<string, readonly string[]>;
