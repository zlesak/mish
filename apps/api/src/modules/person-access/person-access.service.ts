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
  /** The course is still a draft: the student can't open the course itself. */
  readonly courseDraft: boolean;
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
    readonly againFrom: string | null;
    readonly sources: readonly SourceView[];
  }[];
}

export interface PersonAccessView {
  /** A teacher or an administrator sees more by their role than any grant says: nothing is listed. */
  readonly byRole: boolean;
  /** The public sample chapter, when the person does not have it in the open ones: anybody can read it there. */
  readonly publicSample: string | null;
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
    const roles = await this.users.rolesOf(userId);
    if (roles === null) return null;
    const nothing = { byRole: false, publicSample: null, chapters: NOTHING, quizzes: NOTHING };
    if (roles.includes('teacher') || roles.includes('admin')) return { ...nothing, byRole: true };
    // Without a role the matrix allows nothing: only what needs no account is left.
    const sample = await this.chapters.publicSample();
    if (!roles.includes('student')) return { ...nothing, publicSample: sample?.name ?? null };
    // The person as the lists would see them: a student and nothing else.
    const person: Principal = { sub: userId, roles: new Set(['student']) };
    const since = new Date(Date.now() - ENDED_DAYS * 24 * 60 * 60_000);
    const view = await this.chapters.view(person, since);
    const [chapters, quizzes, sampleOpen] = await Promise.all([
      view.list(ACCESS_LIST_MAX),
      this.quizzes.list(person, view, ACCESS_LIST_MAX),
      sample === null ? undefined : view.split([sample.id]),
    ]);
    const named = await this.names([...chapters.elements, ...quizzes.elements].flatMap((item) => [...item.sources]));
    const listView = (list: QuizAccessList): ListView => ({
      openTotal: list.openTotal,
      otherTotal: list.otherTotal,
      elements: list.elements.map((item) => ({
        ...item,
        againFrom: item.againFrom?.toISOString() ?? null,
        sources: item.sources.map(named),
      })),
    });
    return {
      byRole: false,
      publicSample: sample !== null && sampleOpen?.open.length === 0 ? sample.name : null,
      chapters: listView(chapters),
      quizzes: listView(quizzes),
    };
  }

  private async names(sources: readonly QuizSource[]): Promise<(source: QuizSource) => SourceView> {
    const ids = (pick: (s: Exclude<QuizSource, { kind: 'no-chapter' }>) => string | null) => [
      ...new Set(sources.flatMap((s) => (s.kind === 'no-chapter' ? [] : (pick(s) ?? [])))),
    ];
    const [groups, courses, drafts] = await Promise.all([
      this.courses.grantedGroups(ids((s) => s.groupId)),
      this.courses.courseNames(ids((s) => s.courseId)),
      this.courses.draftCourseIds(ids((s) => s.courseId)),
    ]);
    return (s) => {
      if (s.kind === 'no-chapter')
        return {
          kind: s.kind,
          groupId: null,
          groupName: null,
          courseId: null,
          courseName: null,
          courseDraft: false,
          validFrom: null,
          validTo: null,
        };
      return {
        kind: s.kind,
        groupId: s.groupId,
        groupName: s.groupId === null ? null : (groups.get(s.groupId)?.name ?? null),
        courseId: s.courseId,
        courseName: s.courseId === null ? null : (courses.get(s.courseId) ?? null),
        courseDraft: s.courseId !== null && drafts.has(s.courseId),
        validFrom: s.validFrom?.toISOString() ?? null,
        validTo: s.validTo?.toISOString() ?? null,
      };
    };
  }
}
