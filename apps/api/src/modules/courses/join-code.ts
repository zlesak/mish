import { createHmac, randomInt } from 'node:crypto';
import { z } from 'zod';

/**
 * Join codes of groups (ADR 0007 R62, CRS-017): 8 characters of an alphabet without look-alikes (32 symbols, 5 bits
 * each, 40 bits), drawn with the CSPRNG. The server keeps only HMAC-SHA-256 of the normalized code under a key from
 * the configuration: a plain hash of 40 bits could be brute-forced from a database dump in minutes, the keyed one not
 * without the key, which is never in the database. The code appears only in the createGroupJoinCode response.
 */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 8;
const CODE_PATTERN = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/;

export function generateCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/**
 * The code as the student typed it → its canonical form (upper case, without spaces and hyphens, course.yaml
 * GroupJoinInput), or null when that is not a code at all (still JOIN_CODE_INVALID and counted, CRS-018).
 */
export function normalizeCode(typed: string): string | null {
  const code = typed.toUpperCase().replace(/[\s-]/g, '');
  return CODE_PATTERN.test(code) ? code : null;
}

export class JoinCodeHasher {
  constructor(private readonly key: string) {}

  hash(code: string): string {
    return createHmac('sha256', this.key).update(code, 'utf8').digest('hex');
  }
}

/**
 * Settings of the courses module (KD-05: validated once). GROUP_CODE_KEY is the HMAC key of join codes: required in
 * production, at least 32 characters (openssl rand -hex 32). Outside production a fixed development key stands in, so
 * tests and the dev server start without one; it is never accepted with NODE_ENV=production.
 */
export const DEV_GROUP_CODE_KEY = 'mish-dev-only-group-code-key-not-for-production';

export const coursesOptionsSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
    GROUP_CODE_KEY: z.string().min(32).optional(),
  })
  .transform((o, ctx) => {
    if (o.GROUP_CODE_KEY === undefined && o.NODE_ENV === 'production') {
      ctx.addIssue({ code: 'custom', path: ['GROUP_CODE_KEY'], message: 'required in production' });
      return z.NEVER;
    }
    if (o.GROUP_CODE_KEY === DEV_GROUP_CODE_KEY && o.NODE_ENV === 'production') {
      ctx.addIssue({ code: 'custom', path: ['GROUP_CODE_KEY'], message: 'the development key is not allowed' });
      return z.NEVER;
    }
    return { groupCodeKey: o.GROUP_CODE_KEY ?? DEV_GROUP_CODE_KEY };
  });
export type CoursesOptions = z.output<typeof coursesOptionsSchema>;

/** Throws naming the variable, never its value (it is a secret), like loadConfig. */
export function loadCoursesOptions(env: Readonly<Record<string, string | undefined>>): CoursesOptions {
  const parsed = coursesOptionsSchema.safeParse(env);
  if (parsed.success) return parsed.data;
  throw new Error(
    `Invalid configuration: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
  );
}

export const COURSES_OPTIONS = Symbol('mish.courses.options');
