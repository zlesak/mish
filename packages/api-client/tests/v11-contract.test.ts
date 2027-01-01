// What waves 2–4 of v1.1 build on (ADR 0007): reading progress (R56), chapter images (R58), groups with a join code
// (R60–R62), the student search (R61), own running attempts and quizzes needing repair (R55) and the impact preview
// (R63). Removing one from docs/api breaks this file at typecheck once the client is regenerated, and
// check:generated fails until it is.
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { ChapterAccessGrant, ChapterImage, ReadingProgress } from '../src/generated/chapters';
import { UpdateChapterReadingProgressBody, ListChapterReadingProgressQueryParams } from '../src/generated/chapters.zod';
import { ProblemCode as ChapterProblemCode } from '../src/generated/chapters';
import type { Group, JoinCodeIssued, JoinCodeState } from '../src/generated/courses';
import {
  CreateGroupBody,
  CreateGroupJoinCodeBody,
  JoinGroupBody,
  JoinGroupResponse,
} from '../src/generated/courses.zod';
import type { KnownUser, StudentSummary } from '../src/generated/users';
import { SearchStudentsQueryParams, SearchStudentsResponse } from '../src/generated/users.zod';
import type { MyAttempt } from '../src/generated/assessment';
import { ListMyAttemptsQueryParams } from '../src/generated/assessment.zod';
import { ListQuizzesQueryParams } from '../src/generated/quizzes.zod';
import type { ModelImpact } from '../src/generated/models';
import { PreviewModelImpactBody } from '../src/generated/models.zod';

describe('R56 reading progress (V11-4)', () => {
  it('PUT body is exactly { subchapterId, read }; progress carries the last and the read subchapters', () => {
    expect(Object.keys(UpdateChapterReadingProgressBody.shape)).toEqual(['subchapterId', 'read']);
    expectTypeOf<ReadingProgress>().toHaveProperty('lastSubchapterId');
    expectTypeOf<ReadingProgress>().toHaveProperty('readSubchapterIds');
    expect(ListChapterReadingProgressQueryParams.safeParse({ size: 21 }).success).toBe(false);
  });
});

describe('R58 chapter images (V11-5)', () => {
  it('an uploaded image reports its type and dimensions; the new codes are in the enum', () => {
    expectTypeOf<ChapterImage['contentType']>().toEqualTypeOf<'image/png' | 'image/jpeg' | 'image/webp'>();
    expect(Object.values(ChapterProblemCode)).toEqual(
      expect.arrayContaining([
        'IMAGE_INVALID',
        'IMAGE_TOO_LARGE',
        'JOIN_CODE_INVALID',
        'TOO_MANY_ATTEMPTS',
        'GROUP_FULL',
      ]),
    );
  });
});

describe('R60–R62 groups and the join code (V11-7)', () => {
  it('the detail shows the code state, never the code; the code comes only from createGroupJoinCode', () => {
    expectTypeOf<Group>().toHaveProperty('joinCode');
    expectTypeOf<JoinCodeState>().not.toHaveProperty('code');
    expectTypeOf<JoinCodeIssued['code']>().toEqualTypeOf<string>();
    expect(Object.keys(CreateGroupJoinCodeBody.shape)).toEqual(['validFrom', 'validTo']);
  });

  it('group name and description are bounded (DEVCR-V11-1 M2: hostile input up front)', () => {
    expect(CreateGroupBody.safeParse({ name: 'x'.repeat(200) }).success).toBe(true);
    expect(CreateGroupBody.safeParse({ name: 'x'.repeat(201) }).success).toBe(false);
    expect(CreateGroupBody.safeParse({ name: 'G', description: 'x'.repeat(2001) }).success).toBe(false);
  });

  it('joining takes only a code and returns the group, its owner and what it opened, no members or code', () => {
    expect(Object.keys(JoinGroupBody.shape)).toEqual(['code']);
    expect(Object.keys(JoinGroupResponse.shape)).toEqual(['groupId', 'name', 'ownerName', 'chapters', 'courses']);
    const opened = JoinGroupResponse.shape.chapters.unwrap().element;
    expect(Object.keys(opened.shape)).toEqual(['id', 'name']);
  });
});

describe('R61 student search (V11-7)', () => {
  it('q is required with at least 3 characters, at most 20 results, only id, name and login', () => {
    expect(SearchStudentsQueryParams.safeParse({ q: 'ba' }).success).toBe(false);
    expect(SearchStudentsQueryParams.safeParse({ q: 'bar' }).success).toBe(true);
    expect(SearchStudentsQueryParams.safeParse({}).success).toBe(false);
    expect(SearchStudentsQueryParams.safeParse({ q: 'bar', size: 21 }).success).toBe(false);
    expect(Object.keys(SearchStudentsResponse.element.shape).sort()).toEqual(['id', 'login', 'name']);
    expectTypeOf<StudentSummary>().not.toHaveProperty('roles');
    expectTypeOf<KnownUser>().toHaveProperty('login');
  });
});

describe('R55 dashboard data (V11-10)', () => {
  it('own running attempts across quizzes, with the quiz name; quizzes needing repair', () => {
    expect(ListMyAttemptsQueryParams.safeParse({ state: 'in-progress' }).success).toBe(true);
    expect(ListMyAttemptsQueryParams.safeParse({ state: 'submitted' }).success).toBe(false);
    expectTypeOf<MyAttempt>().toHaveProperty('quizName');
    expectTypeOf<MyAttempt>().toHaveProperty('deadline');
    expect(Object.keys(ListQuizzesQueryParams.shape)).toContain('hasIssues');
  });
});

describe('R63 impact preview (V11-9)', () => {
  it('takes the proposed files tree and lists questions by number and reason, never the area colour', () => {
    // PV-7 (MOD-031, MINOR-4 of PV-6): the preview also takes the manual area mapping the save will send.
    expect(Object.keys(PreviewModelImpactBody.shape)).toEqual(['files', 'areaMapping']);
    type Question = ModelImpact['quizzes'][number]['questions'][number];
    expectTypeOf<Question>().toHaveProperty('reason');
    expectTypeOf<Question>().not.toHaveProperty('areaColor');
  });
});

describe('#234 review follow-ups of v1.1 (additive)', () => {
  it('the new problem codes are in the enum; a user grant carries only the user’s display name', () => {
    expect(Object.values(ChapterProblemCode)).toEqual(
      expect.arrayContaining(['IMAGE_QUOTA_EXCEEDED', 'GROUP_LIMIT_REACHED', 'CHAPTER_TOO_LARGE']),
    );
    expectTypeOf<ChapterAccessGrant['userName']>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<ChapterAccessGrant>().not.toHaveProperty('userLogin');
  });
});
