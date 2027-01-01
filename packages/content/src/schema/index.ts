// @mish/content/schema: the zod schema of a chapter document (Editor.js, v1 plugins of R33) and `parseContent`, which
// the server runs on save and import (KD-03) and the editor before sending. A separate entry point, so the reader's
// route (@mish/content + @mish/content/react) does not download zod.
//
// Every inline-HTML field is sanitized while parsing (the one whitelist, `sanitizeInline`), so what the server stores
// is canonical. Unknown keys are dropped; an unknown block type is an error (CONTENT_INVALID with its JSON pointer).
import * as z from 'zod/mini';
// The core by its package name (as in the reader): one shared copy of the whitelist on a route that loads both.
import {
  checkImageDataUrl,
  CREDIT_MAX,
  sanitizeInline,
  tidyCredit,
  type ChapterContent,
  type ImageBlock,
  type ListItem,
} from '@mish/content';
// The SVG whitelist lives only here (server and editor), not in the reader's core (DEVCR-M2-11 F7).
import { checkSvgDataUrl } from '../sanitize/svg.js';

export {
  checkSvgDataUrl,
  MAX_SVG_ATTRIBUTES,
  MAX_SVG_BYTES,
  MAX_SVG_DEPTH,
  MAX_SVG_ELEMENTS,
  sanitizeSvg,
} from '../sanitize/svg.js';

// zod/mini, not the classic API: the same validation at ~5 kB gzip instead of ~90 kB, for the editor's route (M2-10).

export const CONTENT_LIMITS = Object.freeze({
  /**
   * The stored document as UTF-8 JSON (DEVCR-M2-2 MINOR-3). Images are files since v1.1 (ADR 0007 R58, CH-033): a
   * stored block carries only `file.imageId`, so 2 MiB is text and tables. The server checks it on the document it is
   * about to store (`storedDocumentBytes`). v1 had 16 MiB for base64 images; there is no data to convert (D8, #234 T4).
   */
  documentBytes: 2 * 1024 * 1024,
  /**
   * What one save request (and `parseContent`) may carry. Since V11-6 the editor uploads every picture itself (chosen,
   * dropped, pasted as a file or as a data URL: `uploadChapterImage`) and a save carries only ids, so the request is as
   * large as the stored document. Until then it was v1's 16 MiB, because pasted data URLs travelled with the save
   * (DEVCR-V11-5 MAJOR-1). The body limits of chapter save (Nest `bodyLimits`, the nginx location `2m`) follow this
   * value; a data URL from another client is refused by the server (CH-033, #234 T4), a large body with 413.
   */
  requestBytes: 2 * 1024 * 1024,
  blocks: 2000,
  /** Characters of one inline-HTML field before sanitizing. */
  inline: 20_000,
  code: 50_000,
  listItems: 500,
  listDepth: 8,
  tableRows: 200,
  tableColumns: 20,
  alt: 1000,
});

/** An image id (`uploadChapterImage`): the server's ObjectId as 24 lowercase hex characters. */
export const IMAGE_ID = /^[0-9a-f]{24}$/;
/** The largest width and height of a chapter image (FILE-024). */
export const MAX_IMAGE_DIMENSION = 8192;

const BLOCK_ID = /^[A-Za-z0-9_-]{1,64}$/;

const inline = z.pipe(z.string().check(z.maxLength(CONTENT_LIMITS.inline)), z.transform(sanitizeInline));
const blockId = z.string().check(z.regex(BLOCK_ID));
const text = (max: number) => z.string().check(z.maxLength(max));

function listItem(depth: number): z.ZodMiniType<ListItem> {
  return z.object({
    content: inline,
    meta: z.optional(z.object({})),
    items:
      depth >= CONTENT_LIMITS.listDepth
        ? z.array(z.never()).check(z.maxLength(0))
        : z.lazy(() => z.array(listItem(depth + 1)).check(z.maxLength(CONTENT_LIMITS.listItems))),
  }) as unknown as z.ZodMiniType<ListItem>;
}

const imageUrl = z.string().check(
  z.superRefine((url, ctx) => {
    // The browser's check plus, for SVG, the whitelist's canonical form (CH-027, D2): no other SVG can be saved.
    const problem = checkImageDataUrl(url) ?? (url.startsWith('data:image/svg+xml') ? checkSvgDataUrl(url) : null);
    if (problem) ctx.addIssue({ code: 'custom', message: `image ${problem}`, params: { reason: `image-${problem}` } });
  }),
);

/**
 * The image of a block (CH-033, ADR 0007 R58): `{ imageId }` of an uploaded image, or `{ url }` with a data URL (what the
 * editor holds while it uploads, and what the Moodle import builds before it stores the file). The server never stores
 * a data URL: a save carrying one is refused (`image-data-url`, #234 T4). Exactly one of the two.
 */
const imageFile = z.pipe(
  z
    .object({
      imageId: z.optional(z.string().check(z.regex(IMAGE_ID))),
      url: z.optional(imageUrl),
    })
    .check(
      z.superRefine((file, ctx) => {
        if ((file.imageId === undefined) === (file.url === undefined))
          ctx.addIssue({ code: 'custom', message: 'image file', params: { reason: 'image-file' } });
      }),
    ),
  z.transform((file): { imageId: string } | { url: string } =>
    file.imageId !== undefined ? { imageId: file.imageId } : { url: file.url! },
  ),
);
const dimension = z.optional(z.int().check(z.gte(1), z.lte(MAX_IMAGE_DIMENSION)));

const creditText = (max: number) => z.optional(z.nullable(text(max)));
/** CH-069: the origin of a picture's work, by the same rules as a model's (MOD-052). */
const credit = z.optional(
  z.nullable(
    z.object({
      author: creditText(CREDIT_MAX.author),
      source: creditText(CREDIT_MAX.source),
      license: creditText(CREDIT_MAX.license),
    }),
  ),
);

const block = z.discriminatedUnion('type', [
  z.object({ id: blockId, type: z.literal('paragraph'), data: z.object({ text: inline }) }),
  z.object({
    id: blockId,
    type: z.literal('header'),
    data: z.object({ text: inline, level: z.literal([1, 2, 3, 4]) }),
  }),
  z.object({
    id: blockId,
    type: z.literal('list'),
    data: z.object({
      style: z.enum(['ordered', 'unordered']),
      meta: z.optional(
        z.object({
          start: z.optional(z.int().check(z.gte(0), z.lte(100_000))),
          counterType: z.optional(z.enum(['numeric', 'lower-roman', 'upper-roman', 'lower-alpha', 'upper-alpha'])),
        }),
      ),
      items: z.array(listItem(1)).check(z.maxLength(CONTENT_LIMITS.listItems)),
    }),
  }),
  z.object({
    id: blockId,
    type: z.literal('quote'),
    data: z.object({ text: inline, caption: inline, alignment: z.optional(z.enum(['left', 'center'])) }),
  }),
  z.object({
    id: blockId,
    type: z.literal('table'),
    data: z.object({
      withHeadings: z.boolean(),
      content: z
        .array(z.array(inline).check(z.maxLength(CONTENT_LIMITS.tableColumns)))
        .check(z.maxLength(CONTENT_LIMITS.tableRows)),
      caption: z.optional(inline),
    }),
  }),
  z.object({ id: blockId, type: z.literal('code'), data: z.object({ code: text(CONTENT_LIMITS.code) }) }),
  z.object({
    id: blockId,
    type: z.literal('image'),
    data: z.pipe(
      z.object({
        file: imageFile,
        /** Filled by the server from the stored image (reserving space, CLS); a client's value is replaced. */
        width: dimension,
        height: dimension,
        alt: text(CONTENT_LIMITS.alt),
        caption: inline,
        credit,
        withBorder: z.optional(z.boolean()),
        withBackground: z.optional(z.boolean()),
        stretched: z.optional(z.boolean()),
      }),
      // Nothing said = no key at all (a stored `undefined` would become null).
      z.transform(({ credit: said, ...data }) => {
        const tidy = tidyCredit(said);
        return (tidy ? { ...data, credit: tidy } : data) as ImageBlock['data'];
      }),
    ),
  }),
  z.object({
    id: blockId,
    type: z.literal('unconverted'),
    data: z.object({ origin: z.literal('moodle'), text: text(CONTENT_LIMITS.code) }),
  }),
]);

/** The chapter document. Block ids are unique (the outline and the subchapter models refer to them). */
export const chapterContentSchema = z
  .object({
    time: z.optional(z.number()),
    version: z.optional(text(32)),
    blocks: z.array(block).check(z.maxLength(CONTENT_LIMITS.blocks)),
  })
  .check(
    z.superRefine((doc, ctx) => {
      const seen = new Set<string>();
      doc.blocks.forEach((b, index) => {
        if (seen.has(b.id)) {
          ctx.addIssue({
            code: 'custom',
            path: ['blocks', index, 'id'],
            message: 'duplicate block id',
            params: { reason: 'duplicate-id' },
          });
        }
        seen.add(b.id);
      });
    }),
  );

/** One problem in a document, in the shape of `ProblemFieldError` (docs/api/common.yaml). */
export interface ContentError {
  code: 'CONTENT_INVALID';
  /** JSON Pointer (RFC 6901) into the document, e.g. `/blocks/3/type`. */
  pointer: string;
  params: { reason: string };
}

export type ParseContentResult = { ok: true; content: ChapterContent } | { ok: false; errors: ContentError[] };

/** At most this many errors are reported (a broken document must not produce a huge response). */
export const MAX_CONTENT_ERRORS = 20;

const pointer = (path: readonly PropertyKey[]): string =>
  path.map((part) => `/${String(part).replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');

function reasonOf(issue: z.core.$ZodIssue): string {
  if (issue.code === 'custom') return String((issue.params as { reason?: unknown } | undefined)?.reason ?? 'custom');
  if (issue.code === 'invalid_union' && (issue as { note?: string }).note === 'No matching discriminator') {
    return 'unknown-block-type';
  }
  return issue.code.replace(/_/g, '-');
}

/**
 * The size of a document as stored (UTF-8 JSON), checked against CONTENT_LIMITS.documentBytes once its images are
 * ids (the server, before it stores a chapter).
 */
export function storedDocumentBytes(content: unknown): number {
  return utf8Length(JSON.stringify(content));
}

/** UTF-8 length of a string without encoding it. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

const tooLarge: ParseContentResult = {
  ok: false,
  errors: [{ code: 'CONTENT_INVALID', pointer: '', params: { reason: 'document-too-large' } }],
};

/** Validates and sanitizes a chapter document (already parsed JSON). */
export function parseContent(input: unknown): ParseContentResult {
  // The budget first, so an oversized document costs one serialization, not a sanitizer run per field.
  let json: string | undefined;
  try {
    json = JSON.stringify(input);
  } catch {
    json = undefined; // cyclic or BigInt: not JSON at all, the schema reports where
  }
  if (json !== undefined && utf8Length(json) > CONTENT_LIMITS.requestBytes) return tooLarge;
  const result = chapterContentSchema.safeParse(input);
  if (result.success) return { ok: true, content: result.data };
  return {
    ok: false,
    errors: result.error.issues.slice(0, MAX_CONTENT_ERRORS).map((issue) => ({
      code: 'CONTENT_INVALID' as const,
      pointer: pointer(issue.path),
      params: { reason: reasonOf(issue) },
    })),
  };
}

/** `parseContent` for the JSON text the API carries today (`ChapterInput.content`); invalid JSON points at the root. */
export function parseContentJson(text: string): ParseContentResult {
  if (utf8Length(text) > CONTENT_LIMITS.requestBytes) return tooLarge;
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    return { ok: false, errors: [{ code: 'CONTENT_INVALID', pointer: '', params: { reason: 'invalid-json' } }] };
  }
  return parseContent(input);
}
