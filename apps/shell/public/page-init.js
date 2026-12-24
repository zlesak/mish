/* global window, document */
// The one blocking script of index.html (CSP: no inline script), served as written, so kept short: it counts into the
// shell's own code on every route. Before the first paint it sets the remembered colour mode (prefs/theme.ts), hides
// the pre-rendered landing markup off "/" (page-init.css), says when the app cannot start, and notes a press.
(function () {
  var root = document.documentElement;
  function stored(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      // No storage (private mode, blocked site data): the system mode and Czech apply.
      return null;
    }
  }
  // A press before the app runs: it must not move the page then (layout/place.ts). A wheel or a touch scrolls.
  window.addEventListener('pointerdown', pressed, true);
  window.addEventListener('keydown', pressed, true);
  function pressed() {
    root.setAttribute('data-pressed', '');
  }
  var mode = stored('mish.theme');
  if (mode === 'light' || mode === 'dark') root.setAttribute('data-theme', mode);
  if (window.location.pathname !== '/') {
    root.setAttribute('data-prerender', 'hidden');
    // The static <title> names the landing page; until the app sets this page's own title, only the site name.
    document.title = 'MISH';
    // The app is not coming (#647): its entry script did not arrive, or src/index.ts says that the rest of it, a
    // stylesheet included, could not be loaded. Any other lost file does not say so: the app may start all the same.
    window.addEventListener('error', entryLost, true);
    window.addEventListener('mish:unstarted', whenParsed);
  }

  function entryLost(event) {
    var file = event.target;
    var entry = file.tagName === 'SCRIPT' && file.hasAttribute('defer');
    if (entry && new URL(file.src, window.location.href).pathname.indexOf('/static/') === 0) whenParsed();
  }

  function whenParsed() {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', unstarted);
    else unstarted();
  }

  function unstarted() {
    var landing = document.querySelector('#root > [data-prerendered]');
    if (!landing) return;
    var english = stored('mish.language') === 'en';
    var message = document.createElement('div');
    message.className = 'unstarted';
    message.setAttribute('role', 'alert');
    message.lang = english ? 'en' : 'cs';
    var title = document.createElement('h1');
    title.textContent = english ? 'The page could not be loaded.' : 'Stránku se nepodařilo načíst.';
    var button = document.createElement('button');
    button.type = 'button';
    button.textContent = english ? 'Reload the page' : 'Obnovit stránku';
    button.addEventListener('click', function () {
      window.location.reload();
    });
    message.append(title, button);
    landing.replaceWith(message);
  }
})();
