// Public API of the `chapters` module (AR-03). Other modules import only from here.
export { ChaptersModule } from './chapters.module';
export { CHAPTER_NAMES_LIMIT, ChaptersPublicApi, type ChapterForIndex, type ChapterJoinRight } from './public-api';
export { ChapterTextSearch } from './ports';
export { ChapterOutlineSource, type ChapterOutlineView } from './outline-source';
export { ReadingSummarySource } from './reading/summary';
export { ModelChapterAreaLinksModule } from './model-area-links';
export { CourseChaptersModule } from './course-chapters';
export type { QuickChapterView } from './chapter';
export { CHAPTER_BODY_LIMIT, CHAPTER_BODY_LIMIT_PATH, CHAPTER_TOO_LARGE, CHAPTER_WRITE_OPERATIONS } from './body-limit';
export { ChapterUseSource } from './use-source';
export {
  ChapterAccessSources,
  type AccessItem,
  type AccessList,
  type AccessSource,
  type ChapterAccessView,
} from './access-sources';
