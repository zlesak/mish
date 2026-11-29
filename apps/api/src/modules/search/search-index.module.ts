import { Global, Module } from '@nestjs/common';
import { ChapterTextSearch } from '../chapters';
import { ChapterSearchIndex } from './search-index';

/**
 * Provides the `chapters` port ChapterTextSearch app-wide (R26). Global, so ChaptersModule gets it without importing
 * `search` (which imports `chapters`): both the TS and the Nest dependency stay one-way. It imports nothing itself.
 */
@Global()
@Module({
  providers: [{ provide: ChapterTextSearch, useClass: ChapterSearchIndex }],
  exports: [ChapterTextSearch],
})
export class SearchIndexModule {}
