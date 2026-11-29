// Public API of the `search` module (AR-03). Other modules import only from here. `chapters` reaches the index only
// through its own port ChapterTextSearch, which SearchIndexModule provides app-wide.
export { SearchModule } from './search.module';
export { SearchIndexModule } from './search-index.module';
