// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, type StreamEnd } from '@mish/api-client';
import type { Operation } from '@mish/api-client/operations';
import { createCheckFollower } from '../../src/form/checkFollower';
import { CHECK_LIMIT_MS, useUploads, type UploadDeps } from '../../src/form/useUploads';

const obj = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nf 1/1 2/1 3/1\n';
// A frame, a scan and the end marker: a whole picture by its structure.
const jpeg = new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0, 64, 0, 64, 0x01, 0x01, 0x11, 0x00,
  0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x12, 0xff, 0xd9,
]); // prettier-ignore
const files = () => [
  new File([obj], 'koule.obj'),
  ...Array.from({ length: 7 }, (_, i) => new File([jpeg], `textura-${i}.jpg`)),
];

let n = 0;
const fileCheck = (): Operation =>
  ({ id: `op${++n}`, kind: 'file-check', state: 'running', created: '2026-11-29T10:00:00Z' }) as Operation;

function deps(overrides: Partial<UploadDeps> = {}): UploadDeps {
  return {
    upload: vi.fn(async () => fileCheck()) as unknown as UploadDeps['upload'],
    // Every stream is superseded at once (the server's per-user limit): the follower must poll instead.
    follower: createCheckFollower({
      follow: vi.fn(async (): Promise<StreamEnd> => ({ reason: 'superseded', operation: undefined })),
      get: vi.fn(
        async (id: string) =>
          ({ ...fileCheck(), id, state: 'succeeded', result: { uploadId: `u-${id}` } }) as Operation,
      ),
      sleep: async () => undefined,
    }),
    sleep: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('useUploads (ADR 0005 R30)', () => {
  it('8 files at once (1 OBJ + 7 JPG), every stream superseded: all end clean, none "interrupted" (MAJOR 1)', async () => {
    const { result } = renderHook(() => useUploads(deps()));
    act(() => result.current.add(files()));
    await vi.waitFor(() => expect(result.current.entries.map((e) => e.status)).toEqual(Array(8).fill('clean')));
    expect(result.current.entries.every((e) => e.uploadId?.startsWith('u-'))).toBe(true);
  });

  it('a check that waits for the antivirus is marked as delayed (#723)', async () => {
    const follower = {
      watch: vi.fn((_id: string, _signal: AbortSignal, onState?: (state: Operation) => void) => {
        onState?.({ ...fileCheck(), progress: { percent: 5, step: 'VIRUS_SCAN_DELAYED' } });
        return new Promise<undefined>(() => undefined);
      }),
    };
    const { result } = renderHook(() => useUploads(deps({ follower })));
    act(() => result.current.add([new File([obj], 'koule.obj')]));
    await vi.waitFor(() => expect(result.current.entries[0]).toMatchObject({ status: 'checking', delayed: true }));
  });

  it('a 401 upload (the re-login was closed) can be retried: "interrupted", not "rejected"', async () => {
    const unauthenticated = new ApiError({ type: 'x', title: 'x', status: 401, code: 'UNAUTHENTICATED' });
    const upload = vi.fn(async () => Promise.reject(unauthenticated)) as unknown as UploadDeps['upload'];
    const { result } = renderHook(() => useUploads(deps({ upload })));
    act(() => result.current.add([new File([obj], 'koule.obj')]));
    await vi.waitFor(() => expect(result.current.entries[0]?.status).toBe('interrupted'));
  });

  it('a refusal of the upload itself (413) is final: "rejected"', async () => {
    const tooLarge = new ApiError({ type: 'x', title: 'x', status: 413, code: 'FILE_TOO_LARGE' });
    const upload = vi.fn(async () => Promise.reject(tooLarge)) as unknown as UploadDeps['upload'];
    const { result } = renderHook(() => useUploads(deps({ upload })));
    act(() => result.current.add([new File([obj], 'koule.obj')]));
    await vi.waitFor(() => expect(result.current.entries[0]?.status).toBe('rejected'));
  });

  it('a rate limit (nginx 429) or a brief outage (503) is retried by itself with back-off, same upload (R2-1)', async () => {
    const busy = (status: number) => new ApiError({ type: 'x', title: 'x', status, code: 'INTERNAL_ERROR' });
    const answers: (Operation | ApiError)[] = [busy(429), busy(503), fileCheck()];
    const upload = vi.fn(async () => {
      const next = answers.shift()!;
      if (next instanceof ApiError) throw next;
      return next;
    }) as unknown as UploadDeps['upload'];
    const sleep = vi.fn(async (_ms: number, _signal?: AbortSignal) => undefined);
    const { result } = renderHook(() => useUploads(deps({ upload, sleep })));
    act(() => result.current.add([new File([obj], 'koule.obj')]));
    await vi.waitFor(() => expect(result.current.entries[0]?.status).toBe('clean'));
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([2_000, 5_000]);
    const keys = (upload as unknown as { mock: { calls: [{ headers: Record<string, string> }][] } }).mock.calls.map(
      ([request]) => request.headers['Idempotency-Key'],
    );
    expect(new Set(keys).size).toBe(1);
  });

  it('a rate limit that outlasts the retries ends retryable ("Zkusit znovu"), never "rejected"', async () => {
    const limited = new ApiError({ type: 'x', title: 'x', status: 429, code: 'INTERNAL_ERROR' });
    const upload = vi.fn(async () => Promise.reject(limited)) as unknown as UploadDeps['upload'];
    const { result } = renderHook(() => useUploads(deps({ upload })));
    act(() => result.current.add([new File([obj], 'koule.obj')]));
    await vi.waitFor(() => expect(result.current.entries[0]?.status).toBe('interrupted'));
    expect(upload).toHaveBeenCalledTimes(4);
    expect(result.current.entries[0]?.problem).toBe(limited);
  });

  it('removing a file aborts its upload (MINOR 3)', async () => {
    const signals: AbortSignal[] = [];
    const upload = vi.fn(
      (request: { signal?: AbortSignal }) =>
        new Promise<never>(() => {
          signals.push(request.signal!);
        }),
    ) as unknown as UploadDeps['upload'];
    const { result } = renderHook(() => useUploads(deps({ upload })));
    act(() => result.current.add([new File([obj], 'koule.obj')]));
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    act(() => result.current.remove(result.current.entries[0]!.key));
    expect(signals[0]!.aborted).toBe(true);
    expect(result.current.entries).toEqual([]);
  });
});

/** A file whose bytes never come: its check does not end by itself. */
const endless = (name: string) => {
  const file = new File(['x'], name);
  Object.defineProperty(file, 'slice', { value: () => ({ arrayBuffer: () => new Promise(() => undefined) }) });
  return file;
};

describe('useUploads: a picked file is known before its check ends (#732)', () => {
  const names = (list: readonly { file: { name: string } }[]) => list.map((e) => e.file.name);

  it('lists every picked file at once; removing one under check drops it and the next goes on', async () => {
    const { result } = renderHook(() => useUploads(deps()));
    act(() => result.current.add([endless('velka.png'), new File([obj], 'koule.obj')]));
    expect(names(result.current.picked)).toEqual(['velka.png', 'koule.obj']);
    act(() => result.current.remove(result.current.picked[0]!.key));
    await vi.waitFor(() => expect(result.current.entries.map((e) => e.status)).toEqual(['clean']));
    expect(names(result.current.entries)).toEqual(['koule.obj']);
    expect(result.current.picked).toEqual([]);
  });

  it('the same name twice: both are listed, the second one asks once the first is in', async () => {
    const { result } = renderHook(() => useUploads(deps()));
    act(() => result.current.add([new File([jpeg], 'a.jpg'), new File([jpeg], 'a.jpg')]));
    expect(result.current.picked).toHaveLength(2);
    await vi.waitFor(() => expect(result.current.conflict?.conflict.kind).toBe('duplicate'));
    expect(result.current.picked).toHaveLength(1);
    act(() => result.current.conflict!.answer('keep'));
    await vi.waitFor(() => expect(result.current.picked).toEqual([]));
    expect(result.current.entries).toHaveLength(1);
  });

  it('a file that cannot be read (changed on disk) stays in the list as unusable', async () => {
    const file = new File(['x'], 'pryc.png');
    Object.defineProperty(file, 'slice', {
      value: () => ({ arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) }),
    });
    const { result } = renderHook(() => useUploads(deps()));
    act(() => result.current.add([file]));
    await vi.waitFor(() => expect(result.current.entries[0]?.status).toBe('invalid'));
    expect(result.current.entries[0]!.check.errors[0]!.code).toBe('FILE_UNREADABLE');
  });

  it('a check that does not end is given up: the file is unusable and the next one goes on', async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useUploads(deps()));
      act(() => result.current.add([endless('velka.png'), new File([obj], 'koule.obj')]));
      await act(() => vi.advanceTimersByTimeAsync(CHECK_LIMIT_MS + 1_000));
      expect(result.current.entries.map((e) => [e.file.name, e.status])).toEqual([
        ['velka.png', 'invalid'],
        ['koule.obj', expect.not.stringMatching('invalid')],
      ]);
      expect(result.current.picked).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
