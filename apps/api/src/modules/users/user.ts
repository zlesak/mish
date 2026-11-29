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
}

export interface KnownUserView {
  readonly id: string;
  readonly name: string;
  readonly roles: readonly Role[];
  readonly lastSeen: string;
}

export const toView = (doc: KnownUserDocument): KnownUserView => ({
  id: doc._id,
  name: doc.name,
  roles: doc.roles,
  lastSeen: doc.lastSeen.toISOString(),
});

export const listQuerySchema = z.object({
  role: z.enum(['teacher']),
  q: queryText(100).optional(),
  page: z.coerce.number().int().min(0).max(1_000_000).default(0),
  size: z.coerce.number().int().min(1).max(100).default(10),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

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
  const name = cleanName(claims['name']) ?? cleanName(claims['preferred_username']) ?? principalSub;
  return { sub: principalSub, name, roles: [...rolesFromClaims(claims)].sort() };
}

export const nameKey = (name: string): string => normalizeSearchText(name);
