import type { BackendModule, ReadCallback } from 'i18next';
import { isUiLanguage } from './languages';

const namespacePattern = /^[a-z][a-z0-9-]*$/;

/**
 * Loads one namespace of one language lazily: the bundler emits every `locales/<language>/<namespace>.json` as its own
 * chunk, so a remote's texts are downloaded only when the remote first asks for its namespace (R12). The pseudo-locale
 * `cs-XA` is a generated catalog like the others (scripts/generate-pseudo.ts), so no ICU printer ships to the browser.
 */
export async function loadCatalog(language: string, namespace: string): Promise<Record<string, unknown>> {
  if (!namespacePattern.test(namespace)) throw new Error(`invalid namespace "${namespace}"`);
  if (!isUiLanguage(language)) throw new Error(`unsupported language "${language}"`);
  const module = (await import(`../locales/${language}/${namespace}.json`)) as { default: Record<string, unknown> };
  return module.default;
}

/** i18next backend over {@link loadCatalog}. */
export const catalogBackend: BackendModule = {
  type: 'backend',
  init: () => undefined,
  read(language: string, namespace: string, callback: ReadCallback) {
    loadCatalog(language, namespace).then(
      (resources) => callback(null, resources),
      (error: unknown) => callback(error instanceof Error ? error : new Error(String(error)), false),
    );
  },
};
