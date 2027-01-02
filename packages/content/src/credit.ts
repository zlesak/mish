// The origin of a work (MOD-052, CH-069): its author, source and licence, the same for a model and for a picture of a
// chapter. On its own (@mish/content/credit), so a form or a line of it doesn't load the rest of the package.

/** The longest text of each part. */
export const CREDIT_MAX = Object.freeze({ author: 200, source: 2048, license: 200 });

/** The licences offered by name; anything else the teacher writes is shown as written. */
export const LICENCES = ['CC BY 4.0', 'CC BY-SA 4.0', 'CC0 1.0', 'own-work', 'with-permission'] as const;

export interface WorkCredit {
  author?: string;
  source?: string;
  license?: string;
}

/** The parts of a credit, in the order they are shown. */
export const CREDIT_KEYS = ['author', 'source', 'license'] as const;

/** Trimmed, without empty parts; undefined when nothing is said. Reads anything, also a stored or pasted value. */
export function tidyCredit(value: unknown): WorkCredit | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const out: WorkCredit = {};
  for (const key of CREDIT_KEYS) {
    const text = (value as Record<string, unknown>)[key];
    if (typeof text === 'string' && text.trim() !== '') out[key] = text.trim();
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
