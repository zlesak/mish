export { Page, type PageProps } from '../patterns/Page/Page';
export { HISTORY_STEP_EVENT, watchHistorySteps } from '../leave-guard/historySteps';
export { MAIN_CONTENT_ID, PAGE_TITLE_ID, SAME_PAGE_STATE } from '../patterns/Page/ids';
export { formatDocumentTitle, PAGE_SHOWN_AGAIN_EVENT } from '../patterns/Page/useDocumentTitle';
export { useHeadingFocusWhen } from '../patterns/Page/useHeadingFocusWhen';
/** The looks of a whole-page state (@mish/remote-kit ErrorLayout), a chunk of its own. */
export const loadErrorCard = () => import(/* webpackChunkName: 'error-card' */ '../patterns/Page/ErrorCard');
export type { PageStateKind } from '../patterns/Page/ErrorCard';
export type { FaultLabels } from '../patterns/Page/FaultReference';
