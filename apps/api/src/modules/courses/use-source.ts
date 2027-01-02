import { Injectable } from '@nestjs/common';
import { countByState, type ContentCount } from '../../shared/content-count';
import { CoursesService } from './courses.service';

export interface UsedCourse {
  readonly id: string;
  readonly name: string;
  readonly chapterIds: readonly string[];
}

/** #1061 (analytics, the administrator's summary of use): counts and published courses. A port of its own. */
export abstract class CourseUseSource {
  abstract count(): Promise<ContentCount>;
  /** Published courses by name, at most `limit`. */
  abstract published(limit: number): Promise<readonly UsedCourse[]>;
}

@Injectable()
export class CourseUseSourceImpl extends CourseUseSource {
  constructor(private readonly courses: CoursesService) {
    super();
  }

  override count(): Promise<ContentCount> {
    return countByState(this.courses.collection);
  }

  override async published(limit: number): Promise<readonly UsedCourse[]> {
    const docs = await this.courses.collection
      .find({ state: 'published' }, { projection: { name: 1, chapterIds: 1 } })
      .sort({ nameKey: 1, _id: 1 })
      .limit(limit)
      .toArray();
    return docs.map((d) => ({ id: d._id, name: d.name, chapterIds: d.chapterIds }));
  }
}
