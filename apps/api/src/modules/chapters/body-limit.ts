import type { AppError } from '@mish/service-kit';
import { CONTENT_LIMITS } from '@mish/content/schema';

/**
 * Body limit of the chapter writes (T-B7-04, hand-off M2-2 → M2-5): a save request carries the whole document, up to
 * `CONTENT_LIMITS.requestBytes`, so createChapter / updateChapter must accept a body of that size (Nest's default is
 * 100 kB). Since V11-6 that is 2 MiB, the size of the stored document (`CONTENT_LIMITS.documentBytes`): the editor
 * uploads every picture itself and a save carries only ids (until then it was v1's 16 MiB, because pasted data URLs
 * travelled with the save, DEVCR-V11-5 MAJOR-1). The same value is the nginx `client_max_body_size 2m` of the chapter
 * location (infra/nginx/templates/default.conf.template); image uploads have their own location (6m, zone `upload`).
 * The few bytes of the envelope (name, ids, version) count against it too, so a document right at the limit is refused
 * as 413 instead of 422 `document-too-large`; both refuse it.
 */
export const CHAPTER_BODY_LIMIT_BYTES = CONTENT_LIMITS.requestBytes;
/** For express.json (`bytes` units: 1mb = 1024 × 1024 bytes). */
export const CHAPTER_BODY_LIMIT = `${CHAPTER_BODY_LIMIT_BYTES / (1024 * 1024)}mb`;
/** Path the limit applies to (prefix: /api/chapters and everything below it). */
export const CHAPTER_BODY_LIMIT_PATH = '/api/chapters';
/**
 * The operations whose bodies carry a chapter document; the large limit is admitted only for the roles of their matrix
 * role gate (teacher, admin), so nobody else can make the app read 2 MiB (DEVCR-M2-5 MAJOR-1).
 */
export const CHAPTER_WRITE_OPERATIONS = ['createChapter', 'updateChapter'] as const;
/**
 * The answer to a chapter write over the limit (CH-033, #234): what nginx answers for its own 413 too (`@chapter_too_large`
 * in the gateway template, tools/ci/tests/chapter-body-limit.test.ts), so a client never sees the generic file text.
 */
export const CHAPTER_TOO_LARGE: AppError = {
  code: 'CHAPTER_TOO_LARGE',
  params: { maxMegabytes: CHAPTER_BODY_LIMIT_BYTES / (1024 * 1024) },
};
