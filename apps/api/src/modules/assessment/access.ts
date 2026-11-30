// Access to attempts and results (docs/security/permissions.yaml `attempt.*`, `result.*`, ADR 0006 R44, R47–R49).
// One definition per condition in two forms: facts for a loaded object (detail, the guard's check) and a Mongo query
// for lists (README "výpisy nevracejí 403"). Conditions this module cannot express throw (fail closed).
import type { Filter } from 'mongodb';
import type { PendingFilter, Principal, ResourceFacts } from '@mish/service-kit';
import type { AttemptDocument, ResultDocument } from './attempt';

/** `self`: the attempt belongs to the caller. A foreign attempt is denied as 404 for every role (attempt.access-others). */
export function attemptFacts(doc: AttemptDocument): ResourceFacts {
  return { userId: doc.userId, entity: doc, audit: { type: 'attempt', id: doc._id } };
}

/**
 * Facts of a result: `self`, `quiz-owner` (the projection's owner, the last one after deletion, R49) and
 * `show-correct-answers` (the quiz's setting now, or the attempt's snapshot for a deleted quiz, R47).
 */
export function resultFacts(
  doc: ResultDocument,
  principal: Principal,
  owner: string | null,
  showCorrectAnswers: boolean,
): ResourceFacts {
  return {
    userId: doc.userId,
    entity: doc,
    conditions: {
      'quiz-owner': owner !== null && owner === principal.sub,
      'show-correct-answers': showCorrectAnswers,
    },
    audit: { type: 'result', id: doc._id },
  };
}

/** The guard's pending conditions of the attempt state as a query (only `self` exists there). */
export function attemptReadFilter(filter: PendingFilter, principal: Principal): Filter<AttemptDocument> | null {
  if (filter.unrestricted) return {};
  const alternatives = filter.anyOf.map(({ when }) => {
    for (const c of when) if (c !== 'self') throw new Error(`attempt lists cannot filter by condition ${c}`);
    return { userId: principal.sub };
  });
  return alternatives.length === 0 ? null : { $or: alternatives };
}

/**
 * The guard's pending conditions of listQuizResults as a query. `ownedQuizIds` = quizzes the caller owns now in the
 * projection (the condition `quiz-owner`).
 */
export function resultReadFilter(
  filter: PendingFilter,
  principal: Principal,
  ownedQuizIds: readonly string[],
): Filter<ResultDocument> | null {
  if (filter.unrestricted) return {};
  const alternatives = filter.anyOf.map(({ when }) => {
    const clauses: Filter<ResultDocument>[] = when.map((c) => {
      switch (c) {
        case 'self':
          return { userId: principal.sub };
        case 'quiz-owner':
          return { quizId: { $in: [...ownedQuizIds] } };
        default:
          throw new Error(`result lists cannot filter by condition ${c}`);
      }
    });
    return clauses.length === 1 ? clauses[0]! : { $and: clauses };
  });
  if (alternatives.length === 0) return null;
  return alternatives.length === 1 ? alternatives[0]! : { $or: alternatives };
}
