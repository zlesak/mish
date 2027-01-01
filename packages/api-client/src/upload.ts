// Upload of one file with progress (M2-7, ADR 0005 R30): the generated client sends requests with `fetch`, which
// cannot report how much of the body is sent, so a file goes through XMLHttpRequest. Same rules as every other
// request (@mish/auth `authFetch`, R16): `Authorization: Bearer` from the in-memory session (never in the URL), an
// `X-Request-Id`, and an ended session waits for the re-login dialog (W10) instead of failing; the repeat after the
// re-login carries the same `Idempotency-Key`, so the server never stores the file twice. A failure is ApiError.
import { authFetch, getAccessToken, refreshAccessToken } from '@mish/auth';
import { ApiError, toApiError } from './problem';

/** The upload did not reach the server or its answer was lost (network, server gone): "Nahrávání se přerušilo". */
export class UploadInterruptedError extends Error {
  constructor() {
    super('the upload was interrupted before the server answered');
    this.name = 'UploadInterruptedError';
  }
}

/** A transfer that sends no byte this long stands still (#715): the upload ends as interrupted. */
export const UPLOAD_STALL_MS = 60_000;
/**
 * The longest wait for the answer to a file that is sent whole. The server checks it before it answers (antivirus up
 * to 120 s and a minute for the job) and the gateway gives up after 300 s (nginx `proxy_read_timeout`).
 */
export const UPLOAD_ANSWER_MS = 330_000;

export interface UploadRequest {
  /** E.g. `/api/models/uploads` (`uploadModelFile`). */
  url: string;
  file: Blob;
  /** File name sent in the part's `Content-Disposition` (the server keeps a safe form of it). */
  fileName: string;
  /** Name of the multipart field; `file` in model.yaml `ModelFileUpload`. */
  field?: string;
  /**
   * Text fields sent BEFORE the file, in this order (the server streams the file and reads fields that come first,
   * e.g. `mainModelId` of `importChapterFromMoodle`, M2-11 D1).
   */
  fields?: Readonly<Record<string, string>>;
  /** Extra headers, e.g. `Idempotency-Key` (one key per file, kept for every repeat). */
  headers?: Readonly<Record<string, string>>;
  /** Bytes of the request body sent so far (the body is a little larger than the file: multipart framing). */
  onProgress?: (sent: number, total: number) => void;
  signal?: AbortSignal;
}

/** The parts of the session the upload needs; replaceable in tests. */
export interface UploadSession {
  /** A valid access token (refreshed when about to expire), null when there is none. */
  getToken: () => Promise<string | null>;
  /** Refreshes now (the server refused the token); the new token or null when the session has ended. */
  refresh: () => Promise<string | null>;
  /**
   * Waits while the session is ended (the shell's re-login dialog): true = the same user is signed in again, false =
   * the user gave up. Throws SessionUserChangedError when another user signed in (the file is never sent as them).
   */
  waitForSession: () => Promise<boolean>;
  createXhr: () => XMLHttpRequest;
}

/**
 * Default waiting through @mish/auth: `authFetch` holds a request while the session is expired and asks for the
 * re-login, then sends it as the same user (or answers 401 when the user closed the dialog). A cheap public request
 * (`/api/health`) is that probe, so the session rules live in one place.
 */
const defaultSession: UploadSession = {
  getToken: getAccessToken,
  refresh: refreshAccessToken,
  waitForSession: async () => (await authFetch('/api/health', { method: 'GET' })).status !== 401,
  createXhr: () => new XMLHttpRequest(),
};

interface XhrAnswer {
  status: number;
  body: string;
  headers: Headers;
}

function parseHeaders(raw: string): Headers {
  const headers = new Headers();
  for (const line of raw.trim().split(/[\r\n]+/)) {
    const colon = line.indexOf(':');
    if (colon > 0) headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  return headers;
}

function send(request: UploadRequest, token: string | null, session: UploadSession): Promise<XhrAnswer> {
  return new Promise((resolve, reject) => {
    if (request.signal?.aborted) return reject(new DOMException('The upload was aborted', 'AbortError'));
    const xhr = session.createXhr();
    xhr.open('POST', request.url);
    xhr.setRequestHeader('Accept', 'application/json, application/problem+json');
    xhr.setRequestHeader('X-Request-Id', crypto.randomUUID());
    if (token !== null) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    for (const [name, value] of Object.entries(request.headers ?? {})) xhr.setRequestHeader(name, value);
    let stalled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expectWithin = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        stalled = true;
        xhr.abort();
      }, ms);
    };
    let moved = -1;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.loaded >= event.total) expectWithin(UPLOAD_ANSWER_MS);
      // The first report counts too: from then on this browser is known to tell how the transfer goes.
      else if (event.loaded > moved) expectWithin(UPLOAD_STALL_MS);
      moved = Math.max(moved, event.loaded);
      request.onProgress?.(event.loaded, event.lengthComputable ? event.total : 0);
    };
    xhr.upload.onload = () => expectWithin(UPLOAD_ANSWER_MS);
    const onAbort = () => xhr.abort();
    request.signal?.addEventListener('abort', onAbort, { once: true });
    const done = () => {
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', onAbort);
    };
    xhr.onload = () => {
      done();
      resolve({ status: xhr.status, body: xhr.responseText, headers: parseHeaders(xhr.getAllResponseHeaders()) });
    };
    xhr.onerror = () => {
      done();
      reject(new UploadInterruptedError());
    };
    xhr.ontimeout = xhr.onerror;
    xhr.onabort = () => {
      done();
      reject(stalled ? new UploadInterruptedError() : new DOMException('The upload was aborted', 'AbortError'));
    };
    const body = new FormData();
    for (const [name, value] of Object.entries(request.fields ?? {})) body.append(name, value);
    body.append(request.field ?? 'file', request.file, request.fileName);
    // Until the first report of progress the long limit: a browser that reports none must not cut a slow upload.
    expectWithin(UPLOAD_ANSWER_MS);
    xhr.send(body);
  });
}

const toError = (answer: XhrAnswer) =>
  toApiError(new Response(answer.body === '' ? null : answer.body, { status: answer.status, headers: answer.headers }));

const unauthenticated = () =>
  new ApiError({ type: '/problems/unauthorized', title: 'Unauthorized', status: 401, code: 'UNAUTHENTICATED' });

const aborted = () => new DOMException('The upload was aborted', 'AbortError');

/** Rejects as soon as `signal` aborts (the user removed the file while the re-login dialog was open). */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) return Promise.reject(aborted());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(aborted());
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => (signal.removeEventListener('abort', onAbort), resolve(value)),
      (error: unknown) => (signal.removeEventListener('abort', onAbort), reject(error)),
    );
  });
}

/** The page's own origin; tests without a browser count as http://localhost. */
const pageOrigin = () => globalThis.location?.origin ?? 'http://localhost';

/** A token goes only to this app's own origin (R16): `url` is resolved against the page and must stay on it. */
export function isSameOrigin(url: string): boolean {
  try {
    return new URL(url, globalThis.location?.href ?? 'http://localhost/').origin === pageOrigin();
  } catch {
    return false;
  }
}

/**
 * Uploads one file as `multipart/form-data` and resolves with the parsed JSON answer (e.g. the `file-check`
 * Operation of a `202`). Rejects with ApiError (problem+json or a status code), UploadInterruptedError, an AbortError
 * when `signal` aborts (also while waiting for the re-login), or @mish/auth's SessionUserChangedError.
 *
 * Never sends the token to another origin, and never sends without one: no token after the re-login is
 * UNAUTHENTICATED. At most one refresh and one re-login per send, so repeated 401s cannot loop.
 *
 * A refusal as FILE_EMPTY of a file that is not empty is sent once more by itself (#1039), never a third time.
 */
export async function uploadFile<T>(request: UploadRequest, session: UploadSession = defaultSession): Promise<T> {
  if (!isSameOrigin(request.url)) throw new Error(`uploadFile: ${request.url} is not on this app's origin`);
  const { signal } = request;
  const tokenAfterRelogin = async () => {
    if (!(await untilAborted(session.waitForSession(), signal))) throw unauthenticated();
    const token = await session.getToken();
    if (token === null) throw unauthenticated();
    return token;
  };
  const deliver = async (what: UploadRequest) => {
    let token = await session.getToken();
    // No token: the session has ended (or was never there) – wait for the re-login like authFetch does.
    if (token === null) token = await tokenAfterRelogin();
    const answer = await send(what, token, session);
    if (answer.status !== 401) return answer;
    // The API refused a token we thought valid (clock skew, revoked): one refresh, else the session has ended.
    const fresh = await session.refresh();
    return send(what, fresh !== null && fresh !== token ? fresh : await tokenAfterRelogin(), session);
  };
  const refusal = async (answer: XhrAnswer) =>
    answer.status < 200 || answer.status >= 300 ? toError(answer) : undefined;
  let answer = await deliver(request);
  let error = await refusal(answer);
  // The browser may send a file without its content (seen in WebKit): once more, in a new body. The second try
  // reports no progress, so the bar does not start over.
  if (request.file.size > 0 && error?.errors?.some((e) => e.code === 'FILE_EMPTY')) {
    answer = await deliver({ ...request, onProgress: () => undefined });
    error = await refusal(answer);
  }
  if (error) throw error;
  if (answer.body === '') return undefined as T;
  return JSON.parse(answer.body) as T;
}
