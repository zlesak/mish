// Catalogues that a page asks for itself and says the failure of itself (#818): it shows nothing of a catalogue before
// it is here, and never its keys. Here and not in the shell, whose own code has a limit on every page (nfr.md).
import { use, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { i18n } from 'i18next';

/** Whether the texts are here, in the language in use or in the one it falls back to. */
export const hasCatalog = (instance: i18n, namespace: string): boolean =>
  instance.languages.some((language) => instance.hasResourceBundle(language, namespace));

/**
 * i18next does not ask for a failed catalogue again by itself; the next visit does. The visit in which a failure was
 * shown, by the namespaces missing (none once it was left), and the second asking while a later visit waits for it.
 */
const shown = new Map<string, string>();
const asked = new Map<string, Promise<unknown>>();
const failed = new Set<string>();

/**
 * Whether a page has had to say that `namespace` did not come. While it is asked for again, every `useTranslation` that
 * names it suspends, so what only loads it ahead leaves it out, and the part that shows it waits by itself.
 */
export const hasFailed = (namespace: string): boolean => failed.has(namespace);

/**
 * Loads `namespaces` with what renders (it suspends) and tells whether all came. `visit` tells one visit of the page
 * from another (the router's location key); `onMissing` is called once per visit that they did not come.
 */
export function useCatalogs(namespaces: string[], visit: string, onMissing: () => void): boolean {
  const { i18n } = useTranslation(namespaces);
  const missing = namespaces.filter((namespace) => !hasCatalog(i18n, namespace));
  const names = missing.join();
  const asking = `${visit} ${names}`;
  const last = shown.get(names);
  if (names && last !== undefined && last !== visit) {
    const answer = asked.get(asking) ?? i18n.reloadResources([...i18n.languages], missing);
    asked.set(asking, answer);
    use(answer);
  }
  useEffect(() => {
    if (!names) return undefined;
    shown.set(names, visit);
    names.split(',').forEach((namespace) => failed.add(namespace));
    asked.delete(asking);
    onMissing();
    // Back and Forward bring a visit's key again.
    return () => void shown.set(names, '');
  }, [names, visit, asking, onMissing]);
  return !names;
}
