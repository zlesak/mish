import { createStore } from '../prefs/storage';

/**
 * Whether the guided tour runs (#456): started from the offer on the overview or from the account menu ("Prohlídka
 * systému"), rendered by TourHost next to the routes, so it outlives the pages it walks through.
 */
export const tourRunning = createStore<boolean>(() => false);

export const startTour = () => tourRunning.set(true);
export const stopTour = () => tourRunning.set(false);

/**
 * The tour's code (@mish/ui/tour, provided by the shell): never in the shell's entry. It comes with the overview's
 * chunk (TourOfferSlot reads the seen state in its first render) and is loaded here when the tour starts elsewhere.
 */
export const loadTour = () => import('@mish/ui/tour');
export type TourModule = Awaited<ReturnType<typeof loadTour>>;
