import type { PublishAccess } from '@mish/api-client/chapters';
import { intervalToUtc } from '../reader/access-grants';

/**
 * Who a chapter is published for (#248, CRS-023), as the publish dialog holds it: all signed-in users (the default,
 * CRS-013) or selected groups and students with optional days from and until. The server checks everything again;
 * this only prepares the request and the dialog's own messages. Kept out of the dialog's chunk (the editor needs it).
 */
export interface Chosen {
  readonly id: string;
  readonly name: string;
}

export interface PublishChoice {
  readonly audience: 'all-authenticated' | 'selected';
  readonly groups: readonly Chosen[];
  readonly students: readonly Chosen[];
  /** Local days (`YYYY-MM-DD`, empty = open), as the date fields give them. */
  readonly from: string;
  readonly to: string;
}

/** The contract's limit of chosen readers (`PublishAccess.targets`, maxItems). */
export const MAX_PUBLISH_TARGETS = 50;

export const DEFAULT_CHOICE: PublishChoice = {
  audience: 'all-authenticated',
  groups: [],
  students: [],
  from: '',
  to: '',
};

export type ChoiceProblem = 'none-chosen' | 'too-many' | 'order' | 'invalid';

/** The request's `access`, or what is wrong with the choice (shown in the dialog; nothing is sent). */
export function publishAccess(
  choice: PublishChoice,
): { ok: true; access: PublishAccess } | { ok: false; problem: ChoiceProblem } {
  if (choice.audience === 'all-authenticated') return { ok: true, access: { audience: 'all-authenticated' } };
  const targets = [
    ...choice.groups.map((g) => ({ type: 'group' as const, groupId: g.id })),
    ...choice.students.map((s) => ({ type: 'user' as const, userId: s.id })),
  ];
  if (targets.length === 0) return { ok: false, problem: 'none-chosen' };
  if (targets.length > MAX_PUBLISH_TARGETS) return { ok: false, problem: 'too-many' };
  const interval = intervalToUtc(choice.from, choice.to);
  if (!interval.ok) return { ok: false, problem: interval.reason };
  return {
    ok: true,
    access: {
      audience: 'selected',
      targets,
      ...(interval.validFrom ? { validFrom: interval.validFrom } : {}),
      ...(interval.validTo ? { validTo: interval.validTo } : {}),
    },
  };
}

/**
 * DEVCR MAJOR-2: a publish refused after the draft was saved (409 ACCESS_ALL_EXISTS / ALREADY_PUBLISHED, 422
 * GROUP_NOT_FOUND): the edit page shows the problem's own text and the dialog starts from the same choice again (never
 * silently back to "all signed-in"). Carried in the navigation state to the edit page.
 */
export interface PublishFailure {
  readonly problem: string | null;
  readonly choice: PublishChoice | null;
}
