/* global window, document */
// Served as written and counted into the shell's size, so comments are short. Before the first paint: colour mode,
// the pre-rendered landing hidden off "/" and for English, a note that the app cannot start, a note of a press.
(function () {
  var root = document.documentElement;
  function stored(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      // No storage: the system mode and Czech apply.
      return null;
    }
  }
  // Pressed before the app runs: layout/place.ts leaves the page.
  window.addEventListener('pointerdown', pressed, true);
  window.addEventListener('keydown', pressed, true);
  function pressed(event) {
    root.setAttribute('data-pressed', '');
    // landing/keepPlace.ts: a disabled control takes neither the focus nor the caret.
    if (event.type === 'pointerdown') root.pressedOn = event.target;
  }
  var mode = stored('mish.theme');
  if (mode === 'light' || mode === 'dark') root.setAttribute('data-theme', mode);
  // The pre-rendered page is Czech: with English chosen it is not shown first.
  var english = stored('mish.language') === 'en';
  if (window.location.pathname !== '/' || english) {
    root.setAttribute('data-prerender', 'hidden');
    // The static <title> is the landing page's.
    document.title = 'MISH';
    // #647: the entry script lost, or src/index.ts says the rest did not load. Other lost files do not stop the app.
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
