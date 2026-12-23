import type { i18n } from 'i18next';

/** The catalogues of an instance that did not arrive: their texts show as keys until a retry brings them in. */
export interface CatalogFailures {
  subscribe(listener: () => void): () => void;
  missing(): boolean;
  retry(): Promise<void>;
}

const watched = new WeakMap<i18n, CatalogFailures>();

export function watchCatalogs(instance: i18n): void {
  const failed = new Map<string, [language: string, namespace: string]>();
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach((listener) => listener());
  const absent = () => [...failed.values()].filter(([lng, ns]) => !instance.hasResourceBundle(lng, ns));

  instance.on('failedLoading', (lng: string, ns: string) => {
    failed.set(`${lng}|${ns}`, [lng, ns]);
    changed();
  });
  instance.on('loaded', changed);
  watched.set(instance, {
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    missing: () => absent().length > 0,
    async retry() {
      const wanted = absent();
      await instance.reloadResources(
        wanted.map(([lng]) => lng),
        wanted.map(([, ns]) => ns),
      );
      changed();
    },
  });
}

/** Of an instance made by `createI18n`. */
export const catalogFailures = (instance: i18n): CatalogFailures => watched.get(instance)!;
