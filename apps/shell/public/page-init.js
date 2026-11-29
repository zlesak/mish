/* global window, document */
// The one blocking script of index.html (same origin: CSP script-src 'self', no inline script). It runs before the
// first paint and only sets two attributes on <html>:
// - data-theme: the colour mode remembered in this browser (prefs/theme.ts), so a dark page never flashes light;
//   `system` or nothing leaves it to prefers-color-scheme (@mish/tokens).
// - data-prerender="hidden" (and the plain site name as the title) on every path but "/": index.html carries the pre-rendered landing page (VO-06, #116) and
//   is also the SPA fallback for every other route; landing/prerender.css hides that markup (display: none, so also
//   from assistive technology) until the app renders the real route.
(function () {
  var root = document.documentElement;
  var mode = (function () {
    try {
      return window.localStorage.getItem('mish.theme');
    } catch {
      // No storage (private mode, blocked site data): the system mode applies.
      return null;
    }
  })();
  if (mode === 'light' || mode === 'dark') root.setAttribute('data-theme', mode);
  if (window.location.pathname !== '/') {
    root.setAttribute('data-prerender', 'hidden');
    // The static <title> names the landing page; until the app sets this page's own title, only the site name.
    document.title = 'MISH';
  }
})();
