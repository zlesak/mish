export { Page, type PageProps } from '../patterns/Page/Page';
export { HISTORY_STEP_EVENT, watchHistorySteps } from '../leave-guard/historySteps';
export { MAIN_CONTENT_ID, PAGE_TITLE_ID, SAME_PAGE_STATE } from '../patterns/Page/ids';
export { formatDocumentTitle, PAGE_SHOWN_AGAIN_EVENT } from '../patterns/Page/useDocumentTitle';
export { useHeadingFocusWhen } from '../patterns/Page/useHeadingFocusWhen';
export {
  ErrorLayout,
  StatePage,
  failureKind,
  type ErrorLayoutProps,
  type PageStateKind,
  type StatePageProps,
  type StatePageTemplate,
} from '../patterns/Page/ErrorLayout';
export { FaultReference, FaultStrip, faultOf, type Fault, type FaultLabels } from '../patterns/Page/FaultReference';
