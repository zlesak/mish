import type { PendingFilter } from '@mish/service-kit';
import type { Filter } from 'mongodb';

/**
 * The conditions of the permission matrix one list can express, each as a query. Name the condition type at the call
 * (`compileFilter<Doc, Condition>`), so that an entry missing from the map does not compile.
 */
export type ConditionMap<TDocument, TCondition extends string> = Readonly<Record<TCondition, () => Filter<TDocument>>>;

/**
 * The guard's pending filter of a list as a Mongo query (docs/security/README.md "výpisy nevracejí 403"): the
 * conditions of an alternative are ANDed, alternatives ORed. `null` = the caller may see nothing.
 *
 * Fail closed: an alternative with a condition the map does not know, or with no condition at all, matches nothing and is
 * left out as a whole, so no OR or negation can turn it into access.
 */
export function compileFilter<TDocument, TCondition extends string>(
  filter: PendingFilter,
  conditions: ConditionMap<TDocument, TCondition>,
): Filter<TDocument> | null {
  if (filter.unrestricted) return {};
  const known: Readonly<Record<string, () => Filter<TDocument>>> = conditions;
  const alternatives: Filter<TDocument>[] = [];
  for (const { when } of filter.anyOf) {
    if (when.length === 0 || !when.every((c) => Object.hasOwn(known, c))) continue;
    const clauses = when.map((c) => known[c]!());
    alternatives.push(clauses.length === 1 ? clauses[0]! : ({ $and: clauses } as Filter<TDocument>));
  }
  if (alternatives.length === 0) return null;
  return alternatives.length === 1 ? alternatives[0]! : ({ $or: alternatives } as Filter<TDocument>);
}

/** Whether the filter depends on `condition`, so the module has to read what that condition needs. */
export function filterUses(filter: PendingFilter, condition: string): boolean {
  return !filter.unrestricted && filter.anyOf.some(({ when }) => when.includes(condition));
}
