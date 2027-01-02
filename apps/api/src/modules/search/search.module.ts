import { Module } from '@nestjs/common';
import { ChaptersModule } from '../chapters';
import { OperationsModule } from '../operations';
import { ReindexService } from './reindex.service';
import { SearchConsumer } from './search.consumer';
import { SearchController } from './search.controller';
import { SearchIndexModule } from './search-index.module';
import { SnippetService } from './snippets.service';
import { UsersModule } from '../users';

/**
 * The `search` module (#24, ADR 0005 R26): its own projection of chapter text from the outbox (SearchConsumer),
 * searchChapters, reindexSearch from primary data, and — through the global SearchIndexModule — the `chapters` port
 * ChapterTextSearch for listChapters?searchText. Depends on `chapters` (ChaptersPublicApi), never the other way.
 */
@Module({
  imports: [ChaptersModule, OperationsModule, SearchIndexModule, UsersModule],
  controllers: [SearchController],
  providers: [SearchConsumer, ReindexService, SnippetService],
})
export class SearchModule {}
