import { describe, expect, it } from 'vitest';
import type { InputFileDesc } from '@mish/model-files';
import { MAX_PREVIEW_CSV_FILES, distinctCsvIds, readCsvs } from '../../../src/modules/models/tree-files';

// DEVCR-V11-9 MAJOR-1: the same CSV upload may appear under many textures (FILE-002), and a node may have 64 children,
// so a 64 × 64 tree names one CSV 4096 times. Each distinct upload is read and parsed once, so the cost of the preview
// (and of model-processing) is O(distinct files), not O(nodes).

const CSV = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const tree = (textures: number, csvsPerTexture: number, csvId = (_t: number, _c: number) => CSV): InputFileDesc => ({
  uploadId: 'model',
  fileSenseType: 'MODEL',
  relatedFiles: Array.from({ length: textures }, (_, t) => ({
    uploadId: `tex${t}`,
    fileSenseType: 'OTHER_TEXTURE' as const,
    relatedFiles: Array.from({ length: csvsPerTexture }, (__, c) => ({
      uploadId: csvId(t, c),
      fileSenseType: 'CSV_FILE' as const,
    })),
  })),
});

describe('readCsvs (MOD-002, MOD-019 bound)', () => {
  it('MOD-019: a 64 × 64 tree naming one CSV reads and parses it once', async () => {
    const reads: string[] = [];
    const result = await readCsvs(tree(64, 64), new Map(), async (id) => {
      reads.push(id);
      return Buffer.from('#a1b2c3;Oblast\n');
    });
    expect(reads).toEqual([CSV]);
    expect(result.ok && [...result.value.keys()]).toEqual([CSV]);
  });

  it('MOD-002: a bad CSV is CSV_INVALID with its line numbers and the file name, read once', async () => {
    const reads: string[] = [];
    const files = new Map([[CSV, { fileName: 'oblasti.csv' }]]) as never;
    const result = await readCsvs(tree(3, 2), files, async (id) => {
      reads.push(id);
      return Buffer.from('#a1b2c3;Oblast\nspatne\n');
    });
    expect(reads).toHaveLength(1);
    expect(result).toEqual({
      ok: false,
      error: { code: 'CSV_INVALID', params: { fileName: 'oblasti.csv', lines: [2] } },
    });
  });

  it('MOD-043: a new CSV with a colour of several areas is CSV_COLOR_DUPLICATE, a kept one is taken', async () => {
    const files = new Map([[CSV, { fileName: 'oblasti.csv' }]]) as never;
    const read = async () => Buffer.from('#a1b2c3;Hlavice\n#A1B2C3;Krk\n#000001;A\n#000001;B\n#000001;C\n');
    expect(await readCsvs(tree(2, 1), files, read)).toEqual({
      ok: false,
      error: {
        code: 'CSV_COLOR_DUPLICATE',
        params: { fileName: 'oblasti.csv', areas: '#a1b2c3 (Hlavice; Krk), #000001 (A; B; C)' },
      },
    });
    expect((await readCsvs(tree(2, 1), files, read, new Set([CSV]))).ok).toBe(true);
  });

  it('MOD-043: the refusal stays short: long names are cut, further colours are …', async () => {
    const rows = Array.from(
      { length: 22 },
      (_, i) => `#0000${String(i % 11).padStart(2, '0')};${i}${'a'.repeat(5000)}`,
    );
    const result = await readCsvs(tree(1, 1), new Map(), async () => Buffer.from(rows.join('\n')));
    const areas = String(!result.ok && result.error.params?.['areas']);
    expect(areas.length).toBeLessThan(2000);
    expect(areas.startsWith(`#000000 (0${'a'.repeat(79)}…; 11`)).toBe(true);
    expect(areas.endsWith('), …')).toBe(true);
  });

  it('MOD-019: distinct CSV uploads of a tree are counted once each', () => {
    expect(distinctCsvIds(tree(64, 64))).toEqual([CSV]);
    expect(distinctCsvIds(tree(2, 33, (t, c) => `csv-${t}-${c}`))).toHaveLength(66);
    expect(MAX_PREVIEW_CSV_FILES).toBe(64);
  });
});
