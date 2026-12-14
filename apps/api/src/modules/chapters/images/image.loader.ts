import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ProblemException, type Principal, type ResourceFacts, type ResourceLoader } from '@mish/service-kit';
import { isImageId } from './image';
import { ImagesService } from './images.service';

/**
 * checkOrder step "load" for getChapterImage: the image record and the matrix condition `image-chapter-access`
 * (FILE-026, and since #347 an image a readable chapter history holds) with its opposite. Without access the matrix denies as 404 (`chapter.read-image-hidden`), the same answer
 * as for an id that does not exist (D7, S1): the id in the URL tells a caller nothing.
 */
@Injectable()
export class ImageLoader implements ResourceLoader {
  constructor(private readonly images: ImagesService) {}

  async load(request: Request, principal: Principal): Promise<ResourceFacts | undefined> {
    const id = request.params['imageId'];
    // The contract's Id pattern (common.yaml) is 400; an id of that shape that no image can have is simply unknown.
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'imageId', code: 'PATTERN' }] });
    }
    if (!isImageId(id)) return undefined;
    const image = await this.images.get(id);
    if (image === null) return undefined;
    const access = await this.images.canDownload(image, principal);
    return {
      entity: image,
      ownerId: image.uploaderId,
      conditions: { 'image-chapter-access': access, 'not-image-chapter-access': !access },
      audit: { type: 'chapter-image', id: image._id },
    };
  }
}
