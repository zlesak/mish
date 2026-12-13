import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import {
  currentOperation,
  ProblemException,
  type Principal,
  type ResourceFacts,
  type ResourceLoader,
} from '@mish/service-kit';
import { courseFacts } from './access';
import { idSchema, type CourseDocument } from './course';
import { CoursesService } from './courses.service';

/** What the loader hands to the route: the course and, for getCourse, the chapters the caller may read now. */
export interface LoadedCourse {
  readonly course: CourseDocument;
  readonly readable?: ReadonlySet<string>;
}

/**
 * checkOrder step "load" for /courses/{courseId}/**: the course and the facts the matrix needs (published,
 * course-visible, course-owner). A student asking for a draft or a course without a chapter she may read is then denied
 * as 404 by the matrix (`course.read-others` denyAs 404, D7, CRS-006), the same answer as for a missing course; a
 * teacher sees every course (Q10 A), so another teacher's course is 403 on a write (no denyAs on those actions).
 *
 * `course-visible` costs a chapter query and only getCourse's cells use it: computed there, and only for a published
 * course (a draft is never course-visible for anyone who needs the condition).
 */
@Injectable()
export class CourseLoader implements ResourceLoader {
  constructor(private readonly courses: CoursesService) {}

  async load(request: Request, principal: Principal): Promise<ResourceFacts | undefined> {
    const id = idSchema.safeParse(request.params['courseId']);
    if (!id.success) {
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'courseId', code: 'PATTERN' }] });
    }
    const doc = await this.courses.get(id.data);
    if (doc === null) return undefined;
    let readable: ReadonlySet<string> | undefined;
    if (currentOperation(request)?.operationId === 'getCourse' && doc.state === 'published') {
      readable = await this.courses.readable(principal, doc.chapterIds);
    }
    const facts = courseFacts(doc, principal, readable !== undefined && readable.size > 0);
    const entity: LoadedCourse = readable === undefined ? { course: doc } : { course: doc, readable };
    return { ...facts, entity };
  }
}
