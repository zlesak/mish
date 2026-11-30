// Generated from docs/api/common.yaml (components.schemas.ProblemCode) by scripts/generate-problem-codes.ts.
// Do not edit: change the contract and run `pnpm --filter @mish/i18n generate:problem-codes`; check:i18n fails
// when this file is stale or a code has no text in locales/<language>/errors.json (KD-02, #109).
export const problemCodes = [
  'REQUEST_INVALID',
  'UNAUTHENTICATED',
  'ROLE_REQUIRED',
  'NOT_PERMITTED',
  'NOT_FOUND',
  'VERSION_CONFLICT',
  'MODEL_IN_USE',
  'VALIDATION_FAILED',
  'ATTEMPT_CLOSED',
  'ATTEMPT_LIMIT_REACHED',
  'QUIZ_NEEDS_REPAIR',
  'ANSWER_INVALID',
  'AREA_NOT_FOUND',
  'GROUP_SYNCED',
  'GRANT_INHERITED',
  'IDEMPOTENCY_KEY_MISMATCH',
  'OPERATION_FINISHED',
  'MALWARE_DETECTED',
  'FILE_TOO_LARGE',
  'FILE_TYPE_MISMATCH',
  'FILE_SCAN_PENDING',
  'MODEL_PROCESSING',
  'CSV_INVALID',
  'MODEL_NOT_PUBLISHED',
  'CONTENT_INVALID',
  'ARCHIVE_REJECTED',
  'MODEL_CONVERSION_FAILED',
  'INTERNAL_ERROR',
  'SERVICE_UNAVAILABLE',
] as const;

export type ProblemCode = (typeof problemCodes)[number];
