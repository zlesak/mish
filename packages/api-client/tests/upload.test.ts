import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@mish/auth', () => ({
  authFetch: vi.fn(),
  getAccessToken: vi.fn(),
  refreshAccessToken: vi.fn(),
}));
const { uploadFile, UploadInterruptedError } = await import('../src/upload');
const { isApiError } = await import('../src/problem');
type UploadSession = import('../src/upload').UploadSession;

/** One scripted answer of the fake XHR: a status with a body, a network error, or a pause until aborted. */
type Script = { status: number; body?: unknown; headers?: string } | 'network-error' | 'hang';

class FakeXhr {
  static sent: { url: string; headers: Record<string, string>; body: FormData }[] = [];
  static script: Script[] = [];
  url = '';
  headers: Record<string, string> = {};
  status = 0;
  responseText = '';
  private responseHeaders = '';
  upload: { onprogress: ((e: { loaded: number; total: number; lengthComputable: boolean }) => void) | null } = {
    onprogress: null,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  getAllResponseHeaders() {
    return this.responseHeaders;
  }
  abort() {
    this.onabort?.();
  }
  send(body: FormData) {
    FakeXhr.sent.push({ url: this.url, headers: this.headers, body });
    const next = FakeXhr.script.shift() ?? { status: 500 };
    queueMicrotask(() => {
      if (next === 'hang') return;
      if (next === 'network-error') return this.onerror?.();
      this.upload.onprogress?.({ loaded: 50, total: 100, lengthComputable: true });
      this.upload.onprogress?.({ loaded: 100, total: 100, lengthComputable: true });
      this.status = next.status;
      this.responseText = next.body === undefined ? '' : JSON.stringify(next.body);
      this.responseHeaders = next.headers ?? 'content-type: application/json\r\n';
      this.onload?.();
    });
  }
}

function session(overrides: Partial<UploadSession> = {}): UploadSession {
  FakeXhr.sent = [];
  return {
    getToken: vi.fn(async () => 'token-1'),
    refresh: vi.fn(async () => 'token-2'),
    waitForSession: vi.fn(async () => true),
    createXhr: () => new FakeXhr() as unknown as XMLHttpRequest,
    ...overrides,
  };
}

const operation = { id: 'op1', kind: 'file-check', state: 'running', created: '2026-11-29T10:00:00Z' };
const file = new Blob(['v 0 0 0\nf 1 1 1\n']);
const request = { url: '/api/models/uploads', file, fileName: 'femur.obj', headers: { 'Idempotency-Key': 'k-1' } };

describe('uploadFile (XHR with progress, R16)', () => {
  it('sends the file as multipart with Authorization, X-Request-Id and the Idempotency-Key, reports progress', async () => {
    FakeXhr.script = [{ status: 202, body: operation }];
    const progress: number[] = [];
    const s = session();
    await expect(uploadFile({ ...request, onProgress: (sent) => progress.push(sent) }, s)).resolves.toEqual(operation);
    const [sent] = FakeXhr.sent;
    expect(sent!.url).toBe('/api/models/uploads');
    expect(sent!.headers['Authorization']).toBe('Bearer token-1');
    expect(sent!.headers['Idempotency-Key']).toBe('k-1');
    expect(sent!.headers['X-Request-Id']).toMatch(/^[0-9a-f-]{36}$/);
    expect((sent!.body.get('file') as File).name).toBe('femur.obj');
    expect(progress).toEqual([50, 100]);
  });

  it('sends text fields before the file, in order (importChapterFromMoodle: mainModelId first, M2-11 D1)', async () => {
    FakeXhr.script = [{ status: 202, body: operation }];
    await uploadFile({ ...request, fields: { mainModelId: 'm-1', other: 'x' } }, session());
    const body = FakeXhr.sent[0]!.body;
    expect([...body.keys()]).toEqual(['mainModelId', 'other', 'file']);
    expect(body.get('mainModelId')).toBe('m-1');
  });

  it('never puts the token in the URL', async () => {
    FakeXhr.script = [{ status: 202, body: operation }];
    await uploadFile(request, session());
    expect(FakeXhr.sent[0]!.url).not.toContain('token');
  });

  it('a refused token: one refresh and the same request again with the same Idempotency-Key', async () => {
    FakeXhr.script = [
      { status: 401, body: { code: 'UNAUTHENTICATED', status: 401 } },
      { status: 202, body: operation },
    ];
    const s = session();
    await expect(uploadFile(request, s)).resolves.toEqual(operation);
    expect(FakeXhr.sent.map((r) => r.headers['Authorization'])).toEqual(['Bearer token-1', 'Bearer token-2']);
    expect(FakeXhr.sent.map((r) => r.headers['Idempotency-Key'])).toEqual(['k-1', 'k-1']);
  });

  it('the session ended during the upload: waits for the re-login (W10), then repeats', async () => {
    FakeXhr.script = [
      { status: 401, body: { code: 'UNAUTHENTICATED', status: 401 } },
      { status: 202, body: operation },
    ];
    let tokens = ['token-1', 'token-3'];
    const s = session({
      getToken: vi.fn(async () => tokens.shift() ?? null),
      refresh: vi.fn(async () => null),
    });
    await expect(uploadFile(request, s)).resolves.toEqual(operation);
    expect(s.waitForSession).toHaveBeenCalledOnce();
    expect(FakeXhr.sent.map((r) => r.headers['Authorization'])).toEqual(['Bearer token-1', 'Bearer token-3']);
    tokens = [];
  });

  it('no token at the start (session already ended): waits first, never sends without a token', async () => {
    FakeXhr.script = [{ status: 202, body: operation }];
    const tokens: (string | null)[] = [null, 'token-4'];
    const s = session({ getToken: vi.fn(async () => tokens.shift() ?? null) });
    await uploadFile(request, s);
    expect(FakeXhr.sent).toHaveLength(1);
    expect(FakeXhr.sent[0]!.headers['Authorization']).toBe('Bearer token-4');
  });

  it('the user closed the re-login dialog: UNAUTHENTICATED, nothing sent without a token', async () => {
    const s = session({ getToken: vi.fn(async () => null), waitForSession: vi.fn(async () => false) });
    const error = await uploadFile(request, s).catch((e: unknown) => e);
    expect(isApiError(error) && error.code).toBe('UNAUTHENTICATED');
    expect(FakeXhr.sent).toHaveLength(0);
  });

  it('a problem+json refusal becomes ApiError with code and params (e.g. FILE_TOO_LARGE from nginx)', async () => {
    FakeXhr.script = [
      { status: 413, body: { type: '/problems/x', title: 'x', status: 413, code: 'FILE_TOO_LARGE', params: {} } },
    ];
    const error = await uploadFile(request, session()).catch((e: unknown) => e);
    expect(isApiError(error) && [error.status, error.code]).toEqual([413, 'FILE_TOO_LARGE']);
  });

  it('a non-JSON gateway answer becomes SERVICE_UNAVAILABLE', async () => {
    FakeXhr.script = [{ status: 502, headers: 'content-type: text/html\r\n' }];
    const error = await uploadFile(request, session()).catch((e: unknown) => e);
    expect(isApiError(error) && error.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('a network error is UploadInterruptedError (the form offers "Zkusit znovu" for that file)', async () => {
    FakeXhr.script = ['network-error'];
    await expect(uploadFile(request, session())).rejects.toBeInstanceOf(UploadInterruptedError);
  });

  it('never sends the token to another origin (R16): refused before any request', async () => {
    const s = session();
    await expect(uploadFile({ ...request, url: 'https://elsewhere.example/upload' }, s)).rejects.toThrow(/origin/);
    await expect(uploadFile({ ...request, url: '//elsewhere.example/upload' }, s)).rejects.toThrow(/origin/);
    expect(FakeXhr.sent).toHaveLength(0);
    expect(s.getToken).not.toHaveBeenCalled();
  });

  it('no token after the re-login (anonymous, dismissed): UNAUTHENTICATED, never sent without Authorization', async () => {
    const s = session({ getToken: vi.fn(async () => null), waitForSession: vi.fn(async () => true) });
    const error = await uploadFile(request, s).catch((e: unknown) => e);
    expect(isApiError(error) && error.code).toBe('UNAUTHENTICATED');
    expect(FakeXhr.sent).toHaveLength(0);
  });

  it('every answer 401: one refresh, at most one re-login, then UNAUTHENTICATED (no loop)', async () => {
    FakeXhr.script = Array.from({ length: 10 }, () => ({
      status: 401,
      body: { code: 'UNAUTHENTICATED', status: 401 },
    }));
    const s = session({ refresh: vi.fn(async () => 'token-1') });
    const error = await uploadFile(request, s).catch((e: unknown) => e);
    expect(isApiError(error) && error.code).toBe('UNAUTHENTICATED');
    expect(s.refresh).toHaveBeenCalledTimes(1);
    expect(s.waitForSession).toHaveBeenCalledTimes(1);
    expect(FakeXhr.sent).toHaveLength(2);
  });

  it('removing the file while the re-login dialog is open aborts at once, nothing is sent', async () => {
    const controller = new AbortController();
    let release!: (ok: boolean) => void;
    const s = session({
      getToken: vi.fn(async () => null),
      waitForSession: vi.fn(() => new Promise<boolean>((resolve) => (release = resolve))),
    });
    const pending = uploadFile({ ...request, signal: controller.signal }, s);
    await vi.waitFor(() => expect(s.waitForSession).toHaveBeenCalled());
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    release(true);
    expect(FakeXhr.sent).toHaveLength(0);
  });

  it('aborting the signal aborts the request', async () => {
    FakeXhr.script = ['hang'];
    const controller = new AbortController();
    const pending = uploadFile({ ...request, signal: controller.signal }, session());
    await vi.waitFor(() => expect(FakeXhr.sent).toHaveLength(1));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('uploadFile: a transfer that stands still (#715)', () => {
  /** An XHR the test drives itself. */
  class Manual extends FakeXhr {
    static last: Manual;
    override send() {
      Manual.last = this;
    }
    progress(loaded: number) {
      this.upload.onprogress?.({ loaded, total: 100, lengthComputable: true });
    }
    answer() {
      this.status = 202;
      this.responseText = JSON.stringify(operation);
      this.onload?.();
    }
  }
  async function begin() {
    vi.useFakeTimers();
    const outcome = vi.fn();
    void uploadFile(request, session({ createXhr: () => new Manual() as unknown as XMLHttpRequest })).then(
      () => outcome('done'),
      (error: unknown) => outcome((error as Error).name),
    );
    await vi.advanceTimersByTimeAsync(0);
    return outcome;
  }
  const wait = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
  afterEach(() => vi.useRealTimers());

  it('ends as interrupted when no byte goes for a minute', async () => {
    const outcome = await begin();
    Manual.last.progress(0);
    await wait(59);
    expect(outcome).not.toHaveBeenCalled();
    await wait(1);
    expect(outcome).toHaveBeenCalledWith('UploadInterruptedError');
  });

  it('is not cut while it moves, however slowly', async () => {
    const outcome = await begin();
    for (let sent = 1; sent < 20; sent++) {
      await wait(50);
      Manual.last.progress(sent);
    }
    expect(outcome).not.toHaveBeenCalled();
    // The same number again is no movement.
    await wait(30);
    Manual.last.progress(19);
    await wait(30);
    expect(outcome).toHaveBeenCalledWith('UploadInterruptedError');
  });

  it('waits five and a half minutes for the answer once the file is sent', async () => {
    const outcome = await begin();
    Manual.last.progress(100);
    await wait(329);
    expect(outcome).not.toHaveBeenCalled();
    Manual.last.answer();
    await wait(0);
    expect(outcome).toHaveBeenCalledWith('done');
  });

  it('and ends as interrupted when that answer never comes', async () => {
    const outcome = await begin();
    Manual.last.progress(100);
    await wait(330);
    expect(outcome).toHaveBeenCalledWith('UploadInterruptedError');
  });
  it('a browser that reports no progress has the long limit', async () => {
    const outcome = await begin();
    await wait(329);
    expect(outcome).not.toHaveBeenCalled();
    await wait(1);
    expect(outcome).toHaveBeenCalledWith('UploadInterruptedError');
  });
});

describe('uploadFile: the server got no content of a file that has some', () => {
  const empty = (code = 'FILE_TYPE_MISMATCH'): Script => ({
    status: 422,
    body: { type: '/problems/x', title: 'x', status: 422, code, errors: [{ pointer: '/file', code: 'FILE_EMPTY' }] },
  });
  const done: Script = { status: 202, body: operation };
  const denied: Script = { status: 401, body: { code: 'UNAUTHENTICATED', status: 401 } };
  const failure = async (work: Promise<unknown>) => {
    const error = await work.then(
      () => null,
      (e: unknown) => e,
    );
    return isApiError(error) ? [error.code, error.errors?.[0]?.code] : (error as Error | null)?.name;
  };

  it.each(['FILE_TYPE_MISMATCH', 'IMAGE_INVALID'])('sends it once more by itself (%s)', async (code) => {
    FakeXhr.script = [empty(code), done];
    const s = session();
    await expect(uploadFile({ ...request, fields: { mainModelId: 'm-1' } }, s)).resolves.toEqual(operation);
    const [first, second] = FakeXhr.sent;
    expect(FakeXhr.sent).toHaveLength(2);
    expect(second!.body).not.toBe(first!.body);
    expect([...second!.body.keys()]).toEqual(['mainModelId', 'file']);
    expect(second!.headers['Idempotency-Key']).toBe('k-1');
  });

  it('refuses an empty file at once', async () => {
    FakeXhr.script = [empty(), done];
    const result = await failure(uploadFile({ ...request, file: new Blob([]) }, session()));
    expect(result).toEqual(['FILE_TYPE_MISMATCH', 'FILE_EMPTY']);
    expect(FakeXhr.sent).toHaveLength(1);
  });

  it('never sends a third time: the second refusal is the answer', async () => {
    FakeXhr.script = [empty(), empty(), done];
    const result = await failure(uploadFile(request, session()));
    expect(result).toEqual(['FILE_TYPE_MISMATCH', 'FILE_EMPTY']);
    expect(FakeXhr.sent).toHaveLength(2);
  });

  it('another refusal is not sent again', async () => {
    FakeXhr.script = [
      { status: 422, body: { code: 'FILE_TYPE_MISMATCH', status: 422, errors: [{ code: 'FILE_CORRUPTED' }] } },
      done,
    ];
    await failure(uploadFile(request, session()));
    expect(FakeXhr.sent).toHaveLength(1);
  });

  it('cancelling during the second try ends it', async () => {
    FakeXhr.script = [empty(), 'hang'];
    const controller = new AbortController();
    const result = failure(uploadFile({ ...request, signal: controller.signal }, session()));
    await vi.waitFor(() => expect(FakeXhr.sent).toHaveLength(2));
    controller.abort();
    await expect(result).resolves.toBe('AbortError');
  });

  it('progress does not start over in the second try', async () => {
    FakeXhr.script = [empty(), done];
    const progress: number[] = [];
    await uploadFile({ ...request, onProgress: (sent) => progress.push(sent) }, session());
    expect(progress).toEqual([50, 100]);
  });

  it('the upload limit in the second try reaches the caller as 429', async () => {
    FakeXhr.script = [empty(), { status: 429 }];
    const result = await failure(uploadFile(request, session()));
    expect(result).toEqual(['INTERNAL_ERROR', undefined]);
    expect(FakeXhr.sent).toHaveLength(2);
  });

  it('a token refused in the second try is renewed', async () => {
    FakeXhr.script = [empty(), denied, done];
    const s = session();
    await expect(uploadFile(request, s)).resolves.toEqual(operation);
    expect(s.refresh).toHaveBeenCalledOnce();
    expect(FakeXhr.sent.map((r) => r.headers['Authorization'])).toEqual([
      'Bearer token-1',
      'Bearer token-1',
      'Bearer token-2',
    ]);
  });

  it('an ended session before the second try is waited for', async () => {
    FakeXhr.script = [empty(), done];
    const tokens = ['token-1', null, 'token-3'];
    const s = session({ getToken: vi.fn(async () => tokens.shift() ?? null) });
    await expect(uploadFile(request, s)).resolves.toEqual(operation);
    expect(s.waitForSession).toHaveBeenCalledOnce();
    expect(FakeXhr.sent[1]!.headers['Authorization']).toBe('Bearer token-3');
  });
});
