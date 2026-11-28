import { ROLES, type Role } from '../auth/principal';
import type { ResourceFacts } from './engine';
import type { Cell, PermissionMatrix } from './matrix';

/**
 * Test-case generator for the permission matrix (docs/security/README.md "Testy"): every cell of every action gets
 * cases, so a new cell cannot go untested. `allow` → allowed when its conditions hold and denied when any one of them
 * does not; `deny` → 403 (or its denyAs); `undecided` → denied until decided; a role without a cell → denied.
 *
 * Expectations are read from the cell, not from the decision engine. The caller holds only the cell's role and the
 * resource makes exactly the cell's conditions true. Cases for an operation look at all its actions together (that is
 * what a route sees): a denial that another action of the same operation would override is marked `shadowedBy`.
 */
export interface CellCase {
  /** `PERM <action>/<role>: … [<operation>]` (README naming), unique. */
  readonly name: string;
  readonly operationId: string;
  readonly action: string;
  readonly role: Role;
  readonly effect: Cell['effect'] | 'missing';
  readonly question?: string;
  /** The conditions that hold for the generated resource (ownership included). */
  readonly holding: readonly string[];
  /** Builds the resource for a caller with the given sub. */
  readonly resource: (sub: string) => ResourceFacts;
  readonly expected:
    | { readonly allowed: true }
    | { readonly allowed: false; readonly status: 403 | 404 }
    /** Allowed by the matrix, refused at the write step because a write-step condition does not hold (409). */
    | { readonly allowed: false; readonly status: 409; readonly writeStep: string };
  /** Another action of the operation allows this caller anyway; the case is not observable through the operation. */
  readonly shadowedBy?: string;
}

export interface CaseOptions {
  /**
   * Pairs of conditions where exactly one holds for any real object (e.g. ['published', 'draft']): when a case leaves
   * both false, the first is made true, or the other one when the case falsifies the first. Then the generated
   * resource is one the module can actually produce. owner / not-owner is always such a pair (derived from ownerId).
   */
  readonly complementary?: readonly (readonly [string, string])[];
  /**
   * Conditions decided at the write step, not by the guard (permissions.yaml checkOrder `write`): the loader reports
   * them true and the module's conditional write answers 409 (`cancellable` → OPERATION_FINISHED, `not-in-use` →
   * MODEL_IN_USE). A case whose only missing piece for an allow cell is such a condition expects 409, not 403/404.
   */
  readonly writeStepConditions?: readonly string[];
}

const DERIVED = new Set(['owner', 'not-owner', 'self', 'initiator']);
export const OTHER_USER = 'someone-else';

interface Variant {
  readonly label: string;
  readonly trueSet: ReadonlySet<string>;
  readonly falsified?: string;
  readonly expectAllow: boolean;
}

function variantsOf(cell: Cell | undefined): Variant[] {
  if (cell === undefined) return [{ label: 'no cell → denied', trueSet: new Set(), expectAllow: false }];
  const all = new Set(cell.when);
  const when = cell.when.length === 0 ? '' : ` when ${cell.when.join(', ')}`;
  switch (cell.effect) {
    case 'allow':
      return [
        { label: `allowed${when}`, trueSet: all, expectAllow: true },
        ...cell.when.map((c) => ({
          label: `denied unless ${c}`,
          trueSet: new Set(cell.when.filter((x) => x !== c)),
          falsified: c,
          expectAllow: false,
        })),
      ];
    case 'deny':
      return [{ label: `denied${when}`, trueSet: all, expectAllow: false }];
    case 'undecided':
      return [{ label: `undecided (${cell.question ?? '?'}) → denied${when}`, trueSet: all, expectAllow: false }];
  }
}

/** The full set of conditions that hold: the variant's, their complements, and ownership. */
function holdingSet(v: Variant, options: CaseOptions): Set<string> {
  const holding = new Set(v.trueSet);
  for (const [a, b] of [['owner', 'not-owner'] as const, ...(options.complementary ?? [])]) {
    if (holding.has(a) && holding.has(b)) throw new Error(`a cell needs both ${a} and ${b}, declared complementary`);
    if (!holding.has(a) && !holding.has(b))
      holding.add(v.falsified === a ? b : v.falsified === b ? a : b === 'not-owner' ? b : a);
  }
  return holding;
}

function resourceFor(holding: ReadonlySet<string>, conditionNames: ReadonlySet<string>) {
  return (sub: string): ResourceFacts => {
    const conditions: Record<string, boolean> = {};
    for (const c of conditionNames) if (!DERIVED.has(c)) conditions[c] = holding.has(c);
    return {
      ownerId: holding.has('owner') ? sub : OTHER_USER,
      userId: holding.has('self') ? sub : OTHER_USER,
      initiatorId: holding.has('initiator') ? sub : OTHER_USER,
      conditions,
    };
  };
}

function casesFor(
  matrix: PermissionMatrix,
  operationId: string,
  actionIds: readonly string[],
  options: CaseOptions,
): CellCase[] {
  const actions = actionIds.map((id) => {
    const action = matrix.actions.get(id);
    if (action === undefined) throw new Error(`action ${id} is not in the permission matrix`);
    return action;
  });
  const conditionNames = new Set(actions.flatMap((a) => Object.values(a.cells).flatMap((c) => c?.when ?? [])));
  for (const pair of options.complementary ?? []) pair.forEach((c) => conditionNames.add(c));
  const cases: CellCase[] = [];

  for (const action of actions) {
    for (const role of ROLES) {
      const cell = action.cells[role];
      for (const v of variantsOf(cell)) {
        const holding = holdingSet(v, options);
        const applicable = actions.flatMap((a) => {
          const c = a.cells[role];
          return c !== undefined && c.when.every((w) => holding.has(w)) ? [{ action: a.id, cell: c }] : [];
        });
        const allowing = applicable.find((x) => x.cell.effect === 'allow' && x.action !== action.id);
        const status: 403 | 404 = applicable.some((x) => x.cell.denyAs === 404) ? 404 : 403;
        // The guard sees write-step conditions as true. A case goes to the write step (409) only if an allow cell of the
        // role needs nothing but write-step conditions that do not hold here (DEVCR m5: the cell must itself contain
        // the missing condition, an unrelated write-step condition elsewhere does not count).
        const writeStep = new Set(options.writeStepConditions ?? []);
        let missingWriteStep: string | undefined;
        for (const a of actions) {
          const c = a.cells[role];
          if (c?.effect !== 'allow') continue;
          const missing = c.when.filter((w) => !holding.has(w));
          if (missing.length > 0 && missing.every((w) => writeStep.has(w))) {
            missingWriteStep = missing[0];
            break;
          }
        }
        const passesGuard = missingWriteStep !== undefined;
        cases.push({
          name: `PERM ${action.id}/${role}: ${v.label} [${operationId}]`,
          operationId,
          action: action.id,
          role,
          effect: cell?.effect ?? 'missing',
          ...(cell?.question === undefined ? {} : { question: cell.question }),
          holding: [...holding].sort(),
          resource: resourceFor(holding, conditionNames),
          expected: v.expectAllow
            ? { allowed: true }
            : passesGuard
              ? { allowed: false, status: 409, writeStep: missingWriteStep! }
              : { allowed: false, status },
          ...(!v.expectAllow && allowing !== undefined ? { shadowedBy: allowing.action } : {}),
        });
      }
    }
  }
  return cases;
}

/** Cases for one operation (all of its actions together, as the HTTP route sees them). */
export function cellCases(matrix: PermissionMatrix, operationId: string, options: CaseOptions = {}): CellCase[] {
  const actionIds = matrix.operations.get(operationId);
  if (actionIds === undefined) throw new Error(`operation ${operationId} is not in the permission matrix`);
  return casesFor(matrix, operationId, actionIds, options);
}

/** Cases for one action on its own; also covers actions without an operation in the contract yet (contractGap). */
export function actionCellCases(matrix: PermissionMatrix, actionId: string, options: CaseOptions = {}): CellCase[] {
  return casesFor(matrix, `action:${actionId}`, [actionId], options);
}

/** Every cell of the matrix, action by action. */
export function allActionCellCases(matrix: PermissionMatrix, options: CaseOptions = {}): CellCase[] {
  return [...matrix.actions.keys()].flatMap((id) => actionCellCases(matrix, id, options));
}
