// Ports of the `quizzes` module: DI tokens (abstract classes) it owns and that QuizzesModule provides from other
// modules, so tests can replace them and `quizzes` never imports those modules' internals (AR-03, AR-06).

import type { ClientSession } from 'mongodb';
import type { Principal } from '@mish/service-kit';
import type { GrantedGroup } from '../../shared/grant-group';

/**
 * changeQuizOwner (#113, ADR 0005 R32, QZ-044): the new owner must be a known user with the teacher role.
 * QuizzesModule provides it from the `users` module (UsersPublicApi.isTeacher).
 */
export abstract class QuizOwnerDirectory {
  abstract isTeacher(sub: string): Promise<boolean>;
}

/**
 * QZ-095: the students and groups an exception of a quiz names. QuizzesModule provides it from `courses` (groups, with
 * the rules of a chapter grant) and `users`.
 */
export abstract class QuizTargets {
  abstract grantableGroup(principal: Principal, groupId: string): Promise<{ id: string } | null>;
  abstract grantedGroups(ids: readonly string[]): Promise<ReadonlyMap<string, GrantedGroup>>;
  abstract groupIdsOf(sub: string): Promise<readonly string[]>;
  /** Holds the group in the caller's transaction against its deletion; false = it is gone. */
  abstract holdGroup(groupId: string, session: ClientSession): Promise<boolean>;
  /** A person the student search offers (R61). */
  abstract isStudent(sub: string): Promise<boolean>;
  abstract displayNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
}
