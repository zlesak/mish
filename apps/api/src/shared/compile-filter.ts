import { Logger } from '@nestjs/common';
import type { PendingFilter } from '@mish/service-kit';
import type { Filter } from 'mongodb';

/**
 * The conditions of the permission matrix one list can express, each as a query. The call names the condition type
 * (`compileFilter<Doc, Condition>`), so that an entry of that type missing from the map does not compile. A condition
 * added in permissions.yaml does not fail to compile: a test of the module's lists fails.
 */
export type ConditionMap<TDocument, TCondition extends string> = Readonly<Record<TCondition, () => Filter<TDocument>>>;

/**
 * The guard's pending filter of a list as a Mongo query (docs/security/README.md "výpisy nevracejí 403"): the
 * conditions of an alternative are ANDed, alternatives ORed. `null` = the caller may see nothing.
 *
 * Fail closed: an alternative with a condition the map does not know, or with no condition at all, matches nothing and is
 * left out as a whole, so no OR or negation can turn it into access. An unknown condition is logged as an error.
 */
export function compileFilter<TDocument, TCondition extends string>(
  filter: PendingFilter,
  // Not inferred from the map: a call that does not name the condition type does not compile.
  conditions: string extends TCondition ? never : NoInfer<ConditionMap<TDocument, TCondition>>,
): Filter<TDocument> | null {
  if (filter.unrestricted) return {};
  const known: Readonly<Record<string, () => Filter<TDocument>>> = conditions;
  const alternatives: Filter<TDocument>[] = [];
  for (const { action, role, when } of filter.anyOf) {
    const unknown = when.filter((c) => !Object.hasOwn(known, c));
    if (unknown.length > 0) reportUnknown(action, role, unknown);
    if (when.length === 0 || unknown.length > 0) continue;
    const clauses = when.map((c) => known[c]!());
    alternatives.push(clauses.length === 1 ? clauses[0]! : ({ $and: clauses } as Filter<TDocument>));
  }
  if (alternatives.length === 0) return null;
  return alternatives.length === 1 ? alternatives[0]! : ({ $or: alternatives } as Filter<TDocument>);
}

const logger = new Logger('compileFilter');
/** The unknown conditions already logged: once each per process, not once per request. */
const reported = new Set<string>();

function reportUnknown(action: string, role: string, unknown: readonly string[]): void {
  if (unknown.every((c) => reported.has(c))) return;
  for (const c of unknown) reported.add(c);
  logger.error(
    `list filter: unknown condition ${unknown.join(', ')} (action ${action}, role ${role}), it matches nothing`,
  );
}

/** Whether the filter depends on `condition`, so the module has to read what that condition needs. */
export function filterUses(filter: PendingFilter, condition: string): boolean {
  return !filter.unrestricted && filter.anyOf.some(({ when }) => when.includes(condition));
}
