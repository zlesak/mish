import { Injectable } from '@nestjs/common';
import type { Principal } from '@mish/service-kit';
import { ChapterAccessSources } from '../chapters';
import { CoursesPublicApi } from '../courses';
import { QuizAccessSources, type QuizAccessList, type QuizSource } from '../quizzes';
import { UsersPublicApi } from '../users';

/** At most this many open chapters or quizzes, and as many others, in one answer. */
export const ACCESS_LIST_MAX = 1000;
/** A grant that ended longer ago than this is not shown. */
export const ENDED_DAYS = 90;

interface SourceView {
  readonly kind: QuizSource['kind'];
  readonly groupId: string | null;
  /** null = no group source, or the group no longer exists. */
  readonly groupName: string | null;
  readonly courseId: string | null;
  readonly courseName: string | null;
  readonly validFrom: string | null;
  readonly validTo: string | null;
}

interface ListView {
  readonly openTotal: number;
  readonly otherTotal: number;
  readonly elements: readonly {
    readonly id: string;
    readonly name: string;
    readonly status: 'open' | 'upcoming' | 'ended';
    readonly sources: readonly SourceView[];
  }[];
}

export interface PersonAccessView {
  /** A teacher or an administrator sees more by their role than any grant says: nothing is listed. */
  readonly byRole: boolean;
  readonly chapters: ListView;
  readonly quizzes: ListView;
}

const NOTHING: ListView = { openTotal: 0, otherTotal: 0, elements: [] };

@Injectable()
export class PersonAccessService {
  constructor(
    private readonly users: UsersPublicApi,
    private readonly chapters: ChapterAccessSources,
    private readonly quizzes: QuizAccessSources,
    private readonly courses: CoursesPublicApi,
  ) {}

  /** null = no known user of this id. */
  async of(userId: string): Promise<PersonAccessView | null> {
    const profile = (await this.users.profiles([userId])).get(userId);
    if (profile === undefined) return null;
    if (!profile.student) return { byRole: true, chapters: NOTHING, quizzes: NOTHING };
    // The person as the lists would see them: a student and nothing else (`profile.student`).
    const person: Principal = { sub: userId, roles: new Set(['student']) };
    const since = new Date(Date.now() - ENDED_DAYS * 24 * 60 * 60_000);
    const [chapters, quizzes] = await Promise.all([
      this.chapters.list(person, ACCESS_LIST_MAX, since),
      this.quizzes.list(person, ACCESS_LIST_MAX, since),
    ]);
    const named = await this.names([...chapters.elements, ...quizzes.elements].flatMap((item) => [...item.sources]));
    const view = (list: QuizAccessList): ListView => ({
      openTotal: list.openTotal,
      otherTotal: list.otherTotal,
      elements: list.elements.map((item) => ({ ...item, sources: item.sources.map(named) })),
    });
    return { byRole: false, chapters: view(chapters), quizzes: view(quizzes) };
  }

  private async names(sources: readonly QuizSource[]): Promise<(source: QuizSource) => SourceView> {
    const ids = (pick: (s: Exclude<QuizSource, { kind: 'no-chapter' }>) => string | null) => [
      ...new Set(sources.flatMap((s) => (s.kind === 'no-chapter' ? [] : (pick(s) ?? [])))),
    ];
    const [groups, courses] = await Promise.all([
      this.courses.grantedGroups(ids((s) => s.groupId)),
      this.courses.courseNames(ids((s) => s.courseId)),
    ]);
    return (s) => {
      if (s.kind === 'no-chapter')
        return {
          kind: s.kind,
          groupId: null,
          groupName: null,
          courseId: null,
          courseName: null,
          validFrom: null,
          validTo: null,
        };
      return {
        kind: s.kind,
        groupId: s.groupId,
        groupName: s.groupId === null ? null : (groups.get(s.groupId)?.name ?? null),
        courseId: s.courseId,
        courseName: s.courseId === null ? null : (courses.get(s.courseId) ?? null),
        validFrom: s.validFrom?.toISOString() ?? null,
        validTo: s.validTo?.toISOString() ?? null,
      };
    };
  }
}
