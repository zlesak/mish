// What the listings read from their URL state and remember alike; each keeps its own filter schema and query.

export const states = ['published', 'draft'] as const;

/** One state from the Stav ticks: none or both ticked (or values from an edited URL) = no state filter. */
export function stateOf(values: readonly string[]): (typeof states)[number] | undefined {
  const known = states.filter((s) => values.includes(s));
  return known.length === 1 ? known[0] : undefined;
}

/** 1-based page number from the URL; anything else is page 1. */
export function pageOf({ page }: { page: string }): number {
  const number = Number(page);
  return Number.isInteger(number) && number >= 1 ? number : 1;
}

/** The last choice among `scopes` of a listing, kept under `key` on this device (#57). `slice` names it in the log. */
export function scopeMemory<S extends string>(slice: string, key: string, scopes: readonly S[]) {
  return {
    rememberedScope(storage: Pick<Storage, 'getItem'> | undefined): S | undefined {
      try {
        const value = storage?.getItem(key);
        return scopes.find((scope) => scope === value);
      } catch (error) {
        // Storage blocked (private mode, policy): the listing simply starts with its default.
        console.warn(`[${slice}] the remembered scope cannot be read`, (error as Error | undefined)?.name);
        return undefined;
      }
    },
    rememberScope(storage: Pick<Storage, 'setItem'> | undefined, scope: S): void {
      try {
        storage?.setItem(key, scope);
      } catch (error) {
        // Not remembered; the choice still applies to this listing.
        console.warn(`[${slice}] the scope cannot be remembered`, (error as Error | undefined)?.name);
      }
    },
  };
}
