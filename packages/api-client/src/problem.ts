// API errors as `Problem` (RFC 9457 + `code`, docs/api/common.yaml, KD-02). The UI text comes from the catalog by
// `code` + `params` (@mish/i18n problemMessage); `detail` is for developers and logs only.

/** Fields of `Problem` the client relies on (the generated types carry the full shape per module). */
export interface ProblemBody {
  type: string;
  title: string;
  status: number;
  code: string;
  params?: Record<string, unknown>;
  detail?: string;
  instance?: string;
  errors?: { pointer?: string; parameter?: string; code: string; params?: Record<string, unknown> }[];
}

/** A failed API call. Structurally a `Problem`, so TanStack Query's `error` (typed `Problem` by orval) is this. */
export class ApiError extends Error implements ProblemBody {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly code: string;
  readonly params?: Record<string, unknown>;
  readonly detail?: string;
  readonly instance?: string;
  readonly errors?: ProblemBody['errors'];

  constructor(problem: ProblemBody) {
    super(`${problem.status} ${problem.code}`);
    this.name = 'ApiError';
    this.type = problem.type;
    this.title = problem.title;
    this.status = problem.status;
    this.code = problem.code;
    if (problem.params !== undefined) this.params = problem.params;
    if (problem.detail !== undefined) this.detail = problem.detail;
    if (problem.instance !== undefined) this.instance = problem.instance;
    if (problem.errors !== undefined) this.errors = problem.errors;
  }
}

export const isApiError = (error: unknown): error is ApiError => error instanceof ApiError;

/** Who saved the current version, for the texts of a save conflict (`{who, select, …}`). */
export interface SavedBy {
  /** `self`: the caller, in another window; `other`: the server does not say who. */
  who: 'self' | 'named' | 'other';
  /** Only with `named`. */
  name: string;
}

/** Reads a VERSION_CONFLICT's `params.savedBySelf` / `savedByName`; anything else is `other`. */
export function savedBy(error: unknown): SavedBy {
  const params = isApiError(error) && error.code === 'VERSION_CONFLICT' ? error.params : undefined;
  if (params?.['savedBySelf'] === true) return { who: 'self', name: '' };
  const name = params?.['savedByName'];
  return typeof name === 'string' && name !== '' ? { who: 'named', name } : { who: 'other', name: '' };
}

/** No answer, or only a server's or gateway's error: the request may have been done all the same. */
export const isUnanswered = (error: unknown): boolean =>
  !isApiError(error) || error.status >= 500 || error.status === 408;

/**
 * What may be said about a failed write once its page is gone: 'refused' = nothing changed, 'unanswered' = the server
 * may have done it all the same, null = the session ended, so say nothing (someone else may be reading).
 */
export function failureOutcome(error: unknown): 'refused' | 'unanswered' | null {
  // By name: the class is @mish/auth's, which this package does not load for it.
  if (error instanceof Error && error.name === 'SessionUserChangedError') return null;
  if (isUnanswered(error)) return 'unanswered';
  return isApiError(error) && error.status === 401 ? null : 'refused';
}

const isProblemBody = (value: unknown): value is ProblemBody => {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v['code'] === 'string' && typeof v['status'] === 'number';
};

/**
 * The error of a non-2xx response. A problem+json body is kept as it is; anything else (a gateway page, an empty
 * body) gets a code by status: 502/503/504 = SERVICE_UNAVAILABLE (an outage: "try again shortly"), 401 =
 * UNAUTHENTICATED, other = INTERNAL_ERROR. The correlation id (`X-Request-Id`) becomes `instance` when missing.
 */
export async function toApiError(response: Response): Promise<ApiError> {
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    // Not JSON (nginx error page, empty body): classified by status below.
    console.warn(`[@mish/api-client] ${response.status} without a problem body`, (error as Error | undefined)?.name);
  }
  const instance = response.headers.get('X-Request-Id') ?? undefined;
  if (isProblemBody(body)) return new ApiError({ ...body, ...(body.instance || !instance ? {} : { instance }) });
  const code =
    response.status === 401
      ? 'UNAUTHENTICATED'
      : [502, 503, 504].includes(response.status)
        ? 'SERVICE_UNAVAILABLE'
        : 'INTERNAL_ERROR';
  return new ApiError({
    type: 'about:blank',
    title: response.statusText || 'Error',
    status: response.status,
    code,
    ...(instance === undefined ? {} : { instance }),
  });
}
