/**
 * The page-wide signal that the signed-in learner changed their objection (AN-8, ADR 0008 R74, AN-050). The profile in
 * the shell announces it after the server saved the change; every copy of @mish/learning on the page (each remote
 * bundles its own: the package is not an MF shared module) listens and stops or starts its collector without a reload.
 * A DOM event on `window`, because nothing but the page is shared between those copies. It carries the new state only,
 * never who the learner is. This file is all the shell imports from the package (no collector, no React).
 */
export const LEARNING_PREFERENCES_EVENT = 'mish:learning-preferences';

export interface LearningPreferencesDetail {
  readonly objection: boolean;
}

/** Tells the collectors of this page that the objection is now `objection` (call it after the server saved it). */
export function announceLearningPreferences(objection: boolean): void {
  window.dispatchEvent(
    new CustomEvent<LearningPreferencesDetail>(LEARNING_PREFERENCES_EVENT, { detail: { objection } }),
  );
}
