import { errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { err, ok, type Result } from '../result/result';
import type { AppError } from '../result/problem';
import { KeysUnavailableError } from './jwks';
import { rolesFromClaims, type Principal } from './principal';
import { SUBJECT_MAX_LENGTH } from './subject';

export interface TokenVerifierOptions {
  readonly issuer: string;
  readonly audience: string;
  readonly clockToleranceSeconds: number;
  /** Key lookup by `kid`: the realm's JWKS (remote, cached) in the app, a local key set in tests. */
  readonly keys: JWTVerifyGetKey;
}

/** T-B5-02: asymmetric algorithms only; `none` and HMAC (a shared secret the app does not have) never verify. */
export const ALLOWED_ALGORITHMS = ['RS256', 'ES256'] as const;

/** Why a token was rejected; for the log only, the client always gets a plain 401 UNAUTHENTICATED. */
export type TokenRejection =
  | 'missing'
  | 'malformed'
  | 'signature'
  | 'expired'
  | 'not-yet-valid'
  | 'claims'
  | 'algorithm'
  | 'no-subject'
  | 'keys-unavailable';

export interface TokenError extends AppError {
  readonly code: 'UNAUTHENTICATED';
  readonly rejection: TokenRejection;
}

function reject(rejection: TokenRejection): Result<never, TokenError> {
  return err({ code: 'UNAUTHENTICATED', rejection });
}

/** Extracts the bearer token from an Authorization header (R16: also used for files and SSE). */
export function bearerToken(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  // The scheme is case-insensitive (RFC 9110 §11.1).
  const match = /^Bearer ([A-Za-z0-9\-_.]+)$/i.exec(header.trim());
  return match?.[1];
}

/**
 * Verifies a Keycloak access token: signature by the realm JWKS, `iss`, `aud`, `exp`/`nbf` with a small tolerance
 * (T-B5-02, T-B2-03: identity only from a verified JWT). Expected failures come back as a Result (KD-02).
 */
export class TokenVerifier {
  constructor(private readonly options: TokenVerifierOptions) {}

  async verify(token: string | undefined): Promise<Result<Principal, TokenError>> {
    if (token === undefined || token === '') return reject('missing');
    try {
      const { payload } = await jwtVerify(token, this.options.keys, {
        issuer: this.options.issuer,
        audience: this.options.audience,
        algorithms: [...ALLOWED_ALGORITHMS],
        clockTolerance: this.options.clockToleranceSeconds,
        requiredClaims: ['exp', 'sub'],
      });
      if (typeof payload.sub !== 'string' || payload.sub === '') return reject('no-subject');
      if (payload.sub.length > SUBJECT_MAX_LENGTH) return reject('claims');
      return ok({
        sub: payload.sub,
        roles: rolesFromClaims(payload),
        ...(typeof payload.exp === 'number' ? { expiresAt: payload.exp } : {}),
      });
    } catch (e) {
      return reject(classify(e));
    }
  }
}

function classify(e: unknown): TokenRejection {
  if (e instanceof errors.JWTExpired) return 'expired';
  if (e instanceof errors.JWTClaimValidationFailed) return e.claim === 'nbf' ? 'not-yet-valid' : 'claims';
  if (e instanceof errors.JWSSignatureVerificationFailed) return 'signature';
  if (e instanceof errors.JOSEAlgNotAllowed || e instanceof errors.JOSENotSupported) return 'algorithm';
  if (e instanceof errors.JWKSNoMatchingKey || e instanceof errors.JWKSMultipleMatchingKeys) return 'signature';
  if (e instanceof KeysUnavailableError || e instanceof errors.JWKSTimeout || e instanceof errors.JWKSInvalid)
    return 'keys-unavailable';
  if (e instanceof errors.JWSInvalid || e instanceof errors.JWTInvalid) return 'malformed';
  // Anything else (network failure while fetching the JWKS, open circuit) means we could not check the token.
  return 'keys-unavailable';
}
