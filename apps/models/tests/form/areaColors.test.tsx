// @vitest-environment jsdom
// #43 in the form: which texture + CSV pairs are checked (right after the drop, bounded by the texture size), the
// worker request (decode bound, CSV text) and the hook that turns results into Kontrola warnings about the CSV.
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_COLOR_CHECK_SIDE, type FileFinding, type UploadedFileType } from '@mish/model-files';
import { browserDecoder, decodeSize, handleAreaColorRequest, type Decoder } from '../../src/form/areaColors.core';
import { colorPairs, useAreaColorChecks, type RunColorCheck } from '../../src/form/areaColors';
import { LARGE_TEXTURE_PX, type LocalCheck } from '../../src/form/checks';
import { defaultLabel, type EntryStatus, type FileEntry } from '../../src/form/files';

afterEach(() => cleanup());

let n = 0;
function entry(
  name: string,
  type: UploadedFileType | null,
  extra: { check?: Partial<LocalCheck>; status?: EntryStatus; content?: string } = {},
): FileEntry {
  n++;
  const blob = new Blob([extra.content ?? '']);
  return {
    key: `k${n}`,
    file: { name, size: blob.size, slice: (s, e) => blob.slice(s, e) },
    check: { type, errors: [], warnings: [], ...extra.check },
    status: extra.status ?? 'uploading',
    progress: 10,
    idempotencyKey: `i${n}`,
    label: defaultLabel(name),
  };
}
const image = (name: string, size = 512, extra: { status?: EntryStatus } = {}) =>
  entry(name, 'png', { check: { dimensions: { width: size, height: size } }, ...extra });
const csv = (name: string, content = '#ff0000;Hlavice\n', extra: { status?: EntryStatus } = {}) =>
  entry(name, 'csv', { content, ...extra });

describe('colorPairs', () => {
  it('pairs an areas CSV with the image of the same base name, already while uploading', () => {
    const main = image('femur.png');
    const parts = image('parts1.png');
    const areas = csv('parts1.csv');
    expect(colorPairs([main, parts, areas])).toEqual([
      { key: `${parts.key}|${areas.key}`, texture: parts, csv: areas },
    ]);
  });

  it('skips refused files, CSVs without their image and images without a known size', () => {
    expect(colorPairs([image('a.png', 512, { status: 'invalid' }), csv('a.csv')])).toEqual([]);
    expect(colorPairs([image('a.png'), csv('a.csv', '', { status: 'invalid' })])).toEqual([]);
    expect(colorPairs([image('a.png'), csv('b.csv')])).toEqual([]);
    expect(colorPairs([entry('a.png', 'png'), csv('a.csv')])).toEqual([]);
  });

  it(`decoding is bounded: an image over ${LARGE_TEXTURE_PX} px on a side is not checked`, () => {
    expect(colorPairs([image('a.png', LARGE_TEXTURE_PX), csv('a.csv')])).toHaveLength(1);
    expect(colorPairs([image('a.png', LARGE_TEXTURE_PX + 1), csv('a.csv')])).toEqual([]);
  });
});

describe('the worker side', () => {
  it(`decodes at most ${MAX_COLOR_CHECK_SIDE} px on the longer side, aspect kept`, () => {
    expect(decodeSize(4096, 4096)).toEqual({ width: 4096, height: 4096 });
    expect(decodeSize(8192, 4096)).toEqual({ width: 4096, height: 2048 });
    expect(decodeSize(1000, 500)).toEqual({ width: 1000, height: 500 });
  });

  it('decodes like the viewer shows the mask: browser colour management, nearest-neighbour scaling, no smoothing', async () => {
    // The viewer draws the mask from an <img> (default colour management), so the check decodes the same way;
    // 'pixelated' keeps the colours exact when scaling down (DEVCR M2-14a MINOR 3).
    const bitmap = { close: vi.fn() };
    const create = vi.fn(async () => bitmap);
    const context = {
      imageSmoothingEnabled: true,
      drawImage: vi.fn(),
      getImageData: vi.fn(() => ({ width: 2, height: 1, data: new Uint8ClampedArray(8) })),
    };
    vi.stubGlobal('createImageBitmap', create);
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        getContext = () => context;
      },
    );
    try {
      await browserDecoder.decode(new Blob(), { width: 2, height: 1 });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(create).toHaveBeenCalledWith(expect.any(Blob), {
      resizeWidth: 2,
      resizeHeight: 1,
      resizeQuality: 'pixelated',
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'default',
    });
    expect(context.imageSmoothingEnabled).toBe(false);
    expect(bitmap.close).toHaveBeenCalled();
  });

  const solid =
    (hex: string, size = 100): Decoder['decode'] =>
    async () => {
      const data = new Uint8ClampedArray(size * size * 4);
      for (let p = 0; p < data.length; p += 4)
        data.set([1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).concat(255), p);
      return { width: size, height: size, data };
    };

  it('compares the decoded pixels with the CSV, at the bounded size', async () => {
    const decode = vi.fn(solid('#00ff00'));
    const response = await handleAreaColorRequest(
      { texture: new Blob(), csvText: '#ff0000;Hlavice\n#00ff00;Tělo\n', width: 8192, height: 8192 },
      { decode },
    );
    expect(decode).toHaveBeenCalledWith(expect.any(Blob), { width: 4096, height: 4096 });
    expect(response).toEqual({
      findings: [
        {
          code: 'AREA_COLOR_MISSING',
          severity: 'warning',
          params: { color: '#ff0000', name: 'Hlavice' },
        },
      ],
    });
  });

  it('an invalid CSV is not compared; a texture that does not decode is an error answer, never a throw', async () => {
    const decode = vi.fn(solid('#00ff00'));
    expect(
      await handleAreaColorRequest({ texture: new Blob(), csvText: 'nic', width: 1, height: 1 }, { decode }),
    ).toEqual({ findings: [] });
    expect(decode).not.toHaveBeenCalled();
    const broken = { decode: () => Promise.reject(new Error('not an image')) };
    expect(
      await handleAreaColorRequest({ texture: new Blob(), csvText: '#ff0000;A', width: 1, height: 1 }, broken),
    ).toEqual({ error: 'not an image' });
  });
});

describe('useAreaColorChecks', () => {
  const missing: FileFinding = {
    code: 'AREA_COLOR_MISSING',
    severity: 'warning',
    params: { color: '#ff0000', name: 'Hlavice' },
  };

  it('checks each pair once and reports its warnings about the CSV, with the texture name', async () => {
    const run = vi.fn<RunColorCheck>(async () => [missing]);
    const texture = image('parts1.png');
    const areas = csv('parts1.csv', '#ff0000;Hlavice\n');
    const { result, rerender } = renderHook(({ entries }) => useAreaColorChecks(entries, run), {
      initialProps: { entries: [texture, areas] },
    });
    await waitFor(() => expect(result.current).toHaveLength(1));
    expect(result.current[0]).toEqual({
      ...missing,
      params: { color: '#ff0000', name: 'Hlavice', texture: 'parts1' },
      fileKey: areas.key,
      fileName: 'parts1.csv',
    });
    expect(run).toHaveBeenCalledWith({
      texture: expect.any(Blob),
      csvText: '#ff0000;Hlavice\n',
      width: 512,
      height: 512,
    });
    // Upload progress changes the entries, not the pair: no second check.
    rerender({
      entries: [
        { ...texture, progress: 90 },
        { ...areas, status: 'clean' },
      ],
    });
    await act(async () => undefined);
    expect(run).toHaveBeenCalledTimes(1);
    // A second pair dropped later: only the new one is checked.
    const other = [image('parts2.png'), csv('parts2.csv')];
    rerender({ entries: [texture, areas, ...other] });
    await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    await act(async () => undefined);
    expect(run).toHaveBeenCalledTimes(2);
    // The texture removed: its warnings go with it.
    rerender({ entries: [areas] });
    expect(result.current).toEqual([]);
  });

  it('a check that cannot run (no worker in this browser) adds nothing', async () => {
    const run = vi.fn<RunColorCheck>(async () => null);
    const { result } = renderHook(() => useAreaColorChecks([image('a.png'), csv('a.csv')], run));
    await waitFor(() => expect(run).toHaveBeenCalled());
    await act(async () => undefined);
    expect(result.current).toEqual([]);
  });
});
