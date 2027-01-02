import { Body, Controller, Delete, Get, HttpCode, Param, Put, Res } from '@nestjs/common';
import type { Response } from 'express';
import {
  LoadedResource,
  Operation,
  ProblemException,
  Public,
  unwrap,
  ZodBody,
  type ResourceFacts,
} from '@mish/service-kit';
import { sendDownload } from '../../../shared/send-download';
import type { ChapterDocument } from '../chapter';
import { ChapterLoader } from '../chapter.loader';
import { SVG_CSP } from '../images';
import { publicSampleInputSchema, type PublicSampleInput, type PublicSampleMarkView } from './sample';
import { PublicSampleService, type PublicSampleView } from './sample.service';

const chapterOf = (resource: ResourceFacts) => resource.entity as ChapterDocument;

/** Nothing of the sample is kept by a browser or a proxy: taking it back holds at the next request. */
const noStore = (res: Response) => res.setHeader('Cache-Control', 'no-store');

/** The same answer for "no such thing" and "not part of the sample". */
const found = <T>(value: T | null): T => {
  if (value === null) throw new ProblemException({ code: 'NOT_FOUND' });
  return value;
};

/** chapter.yaml `/public-sample/**`: without an account (matrix `public:`), reading only. */
@Controller('public-sample')
export class PublicSampleController {
  constructor(private readonly sample: PublicSampleService) {}

  @Get('status')
  @Public('getPublicSampleStatus')
  async status(@Res({ passthrough: true }) res: Response): Promise<{ available: boolean }> {
    noStore(res);
    return { available: (await this.sample.current()) !== null };
  }

  @Get()
  @Public('getPublicSample')
  async read(@Res({ passthrough: true }) res: Response): Promise<PublicSampleView> {
    noStore(res);
    return found(await this.sample.view());
  }

  @Get('images/:imageId')
  @Public('downloadPublicSampleImage')
  async image(@Param('imageId') imageId: string, @Res() res: Response): Promise<void> {
    noStore(res);
    const image = found(await this.sample.image(imageId));
    res.status(200);
    res.setHeader('Content-Type', image.contentType);
    res.setHeader('Content-Length', String(image.bytes));
    res.setHeader('Content-Disposition', image.contentType === 'image/svg+xml' ? 'attachment' : 'inline');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (image.contentType === 'image/svg+xml') res.setHeader('Content-Security-Policy', SVG_CSP);
    sendDownload(image.stream, res);
  }

  @Get('models/:modelId/files/:fileId')
  @Public('downloadPublicSampleModelFile')
  async file(@Param('modelId') modelId: string, @Param('fileId') fileId: string, @Res() res: Response): Promise<void> {
    noStore(res);
    const file = found(await this.sample.modelFile(modelId, fileId));
    res.status(200);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Length', String(file.bytes));
    res.setHeader('Content-Disposition', 'attachment');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    sendDownload(file.stream, res);
  }
}

/** chapter.yaml `/chapters/{chapterId}/public-sample`: marking the sample (an administrator) and reading the mark. */
@Controller('chapters')
export class PublicSampleMarkController {
  constructor(private readonly sample: PublicSampleService) {}

  @Get(':chapterId/public-sample')
  @Operation('getChapterPublicSample', { load: ChapterLoader })
  get(@LoadedResource() resource: ResourceFacts): Promise<PublicSampleMarkView> {
    return this.sample.markView(chapterOf(resource));
  }

  @Put(':chapterId/public-sample')
  @Operation('setChapterPublicSample', { load: ChapterLoader, audit: { action: 'publish-sample', entity: 'chapter' } })
  async set(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(publicSampleInputSchema)) body: PublicSampleInput,
  ): Promise<PublicSampleMarkView> {
    return unwrap(await this.sample.mark(chapterOf(resource), body));
  }

  @Delete(':chapterId/public-sample')
  @HttpCode(204)
  @Operation('deleteChapterPublicSample', {
    load: ChapterLoader,
    audit: { action: 'unpublish-sample', entity: 'chapter' },
  })
  async remove(@LoadedResource() resource: ResourceFacts): Promise<void> {
    await this.sample.unmark(chapterOf(resource));
  }
}
