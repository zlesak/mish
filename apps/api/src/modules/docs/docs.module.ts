import { Module } from '@nestjs/common';
import { DocsController } from './docs.controller';
import { GuideLoader, ImageLoader } from './docs.loader';
import { DEFAULT_GUIDES_DIR, DocsStore } from './docs.store';

/**
 * The `docs` module (M2-14a): role guides of the documentation from the store in the app image, behind
 * documentation.read / documentation.read-other-roles. It imports no other module.
 */
@Module({
  controllers: [DocsController],
  providers: [{ provide: DocsStore, useFactory: () => new DocsStore(DEFAULT_GUIDES_DIR) }, GuideLoader, ImageLoader],
})
export class DocsModule {}
