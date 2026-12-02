import { Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  CurrentPrincipal,
  IDEMPOTENT_REPLAY_HEADER,
  LoadedResource,
  Operation,
  unwrap,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import { imageLocation, type ChapterImageDocument, type ChapterImageView } from './image';
import { ImageLoader } from './image.loader';
import { ImagesService } from './images.service';

/**
 * Response headers of an SVG (import and migration only, orchestrator decision Q1): the stored SVG is the whitelist's
 * canonical form and the reader shows it through <img> (no script runs there); if it is ever opened as a document,
 * this policy forbids scripts, plugins and loads, and `sandbox` gives it a unique origin.
 */
export const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/** chapter.yaml `uploadChapterImage`, `getChapterImage` (ADR 0007 R58). */
@Controller('chapters/images')
export class ImagesController {
  constructor(private readonly images: ImagesService) {}

  @Post()
  @HttpCode(201)
  @Operation('uploadChapterImage', { audit: { action: 'upload', entity: 'chapter-image' } })
  async upload(
    @Req() req: Request,
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ChapterImageView> {
    const key = req.headers['idempotency-key'];
    const result = await this.images.upload(req, principal.sub, typeof key === 'string' ? key : undefined);
    if (!result.ok) {
      // The rest of a refused body is not read: close the connection instead of keeping it alive.
      res.setHeader('Connection', 'close');
      return unwrap(result);
    }
    if (result.value.replay) res.setHeader(IDEMPOTENT_REPLAY_HEADER, 'true');
    res.setHeader('Location', imageLocation(result.value.image.imageId));
    return result.value.image;
  }

  /** FILE-026: the guard already denied (404) a caller without access; here only the bytes and their headers. */
  @Get(':imageId')
  @Operation('getChapterImage', { load: ImageLoader })
  download(@LoadedResource() resource: ResourceFacts, @Res() res: Response): void {
    const image = resource.entity as ChapterImageDocument;
    res.status(200);
    // The stored type, never one derived from the request (S2).
    res.setHeader('Content-Type', image.contentType);
    res.setHeader('Content-Length', String(image.bytes));
    // PLAN §4 S2: `inline` only for raster images; an SVG opened directly is downloaded, never rendered as a document
    // (the reader fetches it and shows a `blob:` URL in <img>, where the disposition does not apply).
    res.setHeader('Content-Disposition', image.contentType === 'image/svg+xml' ? 'attachment' : 'inline');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('ETag', `"${image.sha256}"`);
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    if (image.contentType === 'image/svg+xml') res.setHeader('Content-Security-Policy', SVG_CSP);
    const stream = this.images.openDownload(image._id);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }
}
