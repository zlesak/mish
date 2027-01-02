// Chapter images (#51, ADR 0007 R58, V11-5): what the rest of the `chapters` module uses. Not part of the module's
// public API (index.ts one level up).
import type { Provider } from '@nestjs/common';
import { IMPORT_VIRUS_SCANNER } from '../import/options';
import { ImageCleanup } from './cleanup';
import { ImageLoader } from './image.loader';
import { IMAGE_VIRUS_SCANNER, ImagesService } from './images.service';

export { ImagesController, SVG_CSP } from './images.controller';
export { ImagesService, IMAGE_VIRUS_SCANNER, type ImageActor, type ResolvedImages } from './images.service';

/** Providers of the images part; the clamd client is the import's (one clamd, one client in this module). */
export const IMAGE_PROVIDERS: Provider[] = [
  { provide: IMAGE_VIRUS_SCANNER, useExisting: IMPORT_VIRUS_SCANNER },
  ImagesService,
  ImageLoader,
  ImageCleanup,
];
