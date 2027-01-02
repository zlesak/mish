import { z } from 'zod';
import { normalizeSearchText } from '@mish/content';
import { rolesFromClaims, type Role } from '@mish/service-kit';
import { queryText } from '../../shared/query-text';

/**
 * Known users (docs/api/users.yaml, ADR 0005 R32, #113): who has signed in at least once, written from authenticated
 * requests. AR-02: the collection carries the module's name.
 */
export const USERS_COLLECTION = 'users';

/** At most one write per user per this interval (R32: "nejvýš 1× za 15 min"); also the precision of `lastSeen`. */
export const LAST_SEEN_INTERVAL_MS = 15 * 60_000;

/** Upper bound of a stored display name (characters). Names are untrusted text from the token. */
export const MAX_NAME_LENGTH = 200;

export interface KnownUserDocument {
  /** Claim `sub` of the verified principal (the same value as `ownerId` / `creatorId` of content). */
  _id: string;
  name: string;
  /** `name` normalized for `q` and sorting (lower case, no diacritics). */
  nameKey: string;
  roles: Role[];
  lastSeen: Date;
  /**
   * Login (claim `preferred_username`) of the last token, v1.1 (R61, V11-7); absent on records written before v1.1
   * until the user's next recorded request.
   */
  login?: string | null;
  /** `login` normalized like `nameKey`, for searchStudents. */
  loginKey?: string | null;
}

export interface KnownUserView {
  readonly id: string;
  readonly name: string;
  readonly login: string | null;
  readonly roles: readonly Role[];
  readonly lastSeen: string;
}

export const toView = (doc: KnownUserDocument): KnownUserView => ({
  id: doc._id,
  name: doc.name,
  login: doc.login ?? null,
  roles: doc.roles,
  lastSeen: doc.lastSeen.toISOString(),
});

/** users.yaml `PersonSummary` (#1061): a row of searchPeople; `lastSeen` is only in getPerson, which is audited. */
export type PersonSummaryView = Omit<KnownUserView, 'lastSeen'>;

export const toPersonSummary = (doc: KnownUserDocument): PersonSummaryView => ({
  id: doc._id,
  name: doc.name,
  login: doc.login ?? null,
  roles: doc.roles,
});

/** users.yaml `StudentSummary` (R61, S7): id, name and login, nothing else. */
export interface StudentSummaryView {
  readonly id: string;
  readonly name: string | null;
  readonly login: string | null;
}

export const toStudentSummary = (doc: Pick<KnownUserDocument, '_id' | 'name' | 'login'>): StudentSummaryView => ({
  id: doc._id,
  name: doc.name,
  login: doc.login ?? null,
});

/** searchStudents (AUTH-026, S7): `q` at least STUDENT_QUERY_MIN characters after trimming, at most 20 results. */
export const STUDENT_QUERY_MIN = 3;
export const STUDENT_RESULTS_MAX = 20;

export const studentQuerySchema = z.object({
  q: queryText(100)
    .transform((q) => q.trim())
    // Measured on what is searched (DEVCR-V11-7 MAJOR-1): normalization drops combining marks, so "◌́◌́◌́" would become
    // "" and match every student.
    .refine((q) => [...nameKey(q)].length >= STUDENT_QUERY_MIN, { error: 'too short' }),
  size: z.coerce.number().int().min(1).max(STUDENT_RESULTS_MAX).default(STUDENT_RESULTS_MAX),
});
export type StudentQuery = z.output<typeof studentQuerySchema>;

export const listQuerySchema = z.object({
  role: z.enum(['teacher']),
  q: queryText(100).optional(),
  page: z.coerce.number().int().min(0).max(1_000_000).default(0),
  size: z.coerce.number().int().min(1).max(100).default(10),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

/** searchPeople (#1061): `q` as in searchStudents, paged; the page is bounded so a search never lists everybody. */
export const PEOPLE_PAGE_MAX = 50;

/** searchPeople: the words of `q`, each once, without the spaces between them. */
export const searchWords = (q: string): string[] =>
  [...new Set(nameKey(q).split(/\s+/u))].filter((word) => word !== '');

export const peopleQuerySchema = z.object({
  // "a a" would find almost everybody: the minimum counts the different words, not the spaces and repeats.
  q: studentQuerySchema.shape.q.refine((q) => [...searchWords(q).join('')].length >= STUDENT_QUERY_MIN, {
    error: 'too short',
  }),
  page: z.coerce.number().int().min(0).max(1_000_000).default(0),
  size: z.coerce.number().int().min(1).max(PEOPLE_PAGE_MAX).default(20),
});
export type PeopleQuery = z.output<typeof peopleQuerySchema>;

/** searchPeople: more words of one query than this add nothing (a name has fewer), so they are left out. */
export const PEOPLE_WORDS_MAX = 5;

/**
 * A display name from token claims as plain, untrusted text: control and format characters (bidi overrides, zero
 * width) removed, whitespace collapsed, at most MAX_NAME_LENGTH characters. Markup is kept as literal text; it is never
 * interpreted here and the UI renders it as text. Empty → null.
 */
export function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = [
    ...value
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim(),
  ]
    .slice(0, MAX_NAME_LENGTH)
    .join('')
    .trim();
  return text === '' ? null : text;
}

export interface SeenUser {
  readonly sub: string;
  readonly name: string;
  /** Claim `preferred_username` as untrusted text (cleanName); null when the token has none. */
  readonly login: string | null;
  readonly roles: Role[];
}

/**
 * The known-user record of one request, or null when nothing may be written.
 *
 * `principalSub` is the subject the guard verified in this request; `authorization` is the very header it verified.
 * The header's payload is decoded (not verified again) only for the display name and the realm roles; the id is always
 * the principal's, and a payload whose `sub` is not the principal's is ignored (a mismatch means the header is not the
 * one the guard checked).
 */
export function seenUserFrom(principalSub: string | undefined, authorization: string | undefined): SeenUser | null {
  if (principalSub === undefined || principalSub === '' || authorization === undefined) return null;
  const match = /^Bearer ([A-Za-z0-9\-_]+)\.([A-Za-z0-9\-_]+)\.([A-Za-z0-9\-_]*)$/i.exec(authorization.trim());
  if (match === null) return null;
  let claims: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(match[2]!, 'base64url').toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    claims = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (claims['sub'] !== principalSub) return null;
  const login = cleanName(claims['preferred_username']);
  const name = cleanName(claims['name']) ?? login ?? principalSub;
  return { sub: principalSub, name, login, roles: [...rolesFromClaims(claims)].sort() };
}

export const nameKey = (name: string): string => normalizeSearchText(name);
