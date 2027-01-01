// Public runtime of @mish/api-client: the request path and errors, and the operation stream. The generated module
// clients are separate entry points (`@mish/api-client/<module>`, `.../<module>/zod`), so a remote bundles only its
// own module's functions, hooks and schemas, and nothing of it is on the shell's first load.
export { apiFetch } from './fetcher';
export {
  ApiError,
  failureOutcome,
  isApiError,
  isUnanswered,
  savedBy,
  toApiError,
  type ProblemBody,
  type SavedBy,
} from './problem';
export { editorQuery, editorQueryKey } from './editor-query';
export { useDropGone } from './use-gone';
export { useAction } from './use-action';
export { queryDefaults, retryPicture, retryUnlessRefused } from './retry';
export {
  answerWithin,
  createdItem,
  madeId,
  isStored,
  nextVersion,
  publishedAt,
  publishSaved,
  sameContent,
  sendCreate,
  sendSave,
  isServerFault,
  type LostSave,
  type OpenCreate,
} from './publish';
export { MAX_CONTENT_QUERY, MAX_SEARCH_TEXT, MAX_USER_QUERY, shortenQuery, type ShortenedQuery } from './query-length';
export { SAVE_SLOW_MS, useTakesLong } from './waiting';
export { followOperation, readEvents, type FollowOptions, type StreamEnd } from './operation-stream';
export { uploadFile, UploadInterruptedError, type UploadRequest, type UploadSession } from './upload';
