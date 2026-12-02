import { CONTENT_LIMITS } from '@mish/content/schema';

/**
 * Body limit of the chapter writes (T-B7-04, hand-off M2-2 → M2-5): a save request carries the whole document, up to
 * `CONTENT_LIMITS.requestBytes`, so createChapter / updateChapter must accept a body of that size (Nest's default is
 * 100 kB). Until V11-6 that is v1's 16 MiB: the editor still sends pasted images as data URLs, which the server turns
 * into files; the stored document itself has 2 MiB (`CONTENT_LIMITS.documentBytes`, checked after the conversion,
 * DEVCR-V11-5 MAJOR-1). V11-6 lowers it once the editor uploads images directly. The same value is the nginx
 * `client_max_body_size 16m` of the chapter location (infra/nginx/templates/default.conf.template); image uploads have
 * their own location (6m, zone `upload`). The few bytes of the envelope (name, ids, version) count against it too, so a
 * document right at the limit is refused as 413 instead of 422 `document-too-large`; both refuse it.
 */
export const CHAPTER_BODY_LIMIT_BYTES = CONTENT_LIMITS.requestBytes;
/** For express.json (`bytes` units: 1mb = 1024 × 1024 bytes). */
export const CHAPTER_BODY_LIMIT = `${CHAPTER_BODY_LIMIT_BYTES / (1024 * 1024)}mb`;
/** Path the limit applies to (prefix: /api/chapters and everything below it). */
export const CHAPTER_BODY_LIMIT_PATH = '/api/chapters';
/**
 * The operations whose bodies carry a chapter document; the large limit is admitted only for the roles of their matrix
 * role gate (teacher, admin), so nobody else can make the app read 16 MiB (DEVCR-M2-5 MAJOR-1).
 */
export const CHAPTER_WRITE_OPERATIONS = ['createChapter', 'updateChapter'] as const;
