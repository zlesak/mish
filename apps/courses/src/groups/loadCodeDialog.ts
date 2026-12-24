/**
 * The code of the dialog of a new join code, asked for before the join code itself (#665). A module of its own, so that
 * a test can stand in for the load.
 */
export const loadCodeDialog = () => import('@mish/ui/dialog');
