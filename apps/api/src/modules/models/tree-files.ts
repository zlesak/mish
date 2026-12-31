// Files of a proposed tree as model-processing and the impact preview read them (MOD-002, FILE-010, MOD-019).
// FILE-002 lets one upload appear in many branches and a node may have 64 children, so a tree can name the same CSV
// thousands of times (DEVCR-V11-9 MAJOR-1). Everything here works per DISTINCT upload: each CSV is read and parsed once,
// and the preview refuses more than MAX_PREVIEW_CSV_FILES distinct CSVs before reading any (≤ 64 × 1 MiB, K2).
import { err, ok, type AppError, type Result } from '@mish/service-kit';
import {
  decodeText,
  duplicateAreaColors,
  parseAreasCsv,
  type InputFileDesc,
  type ModelFileNode,
} from '@mish/model-files';

/** Distinct CSV uploads the preview reads at most: one per texture of the 64 a node may hold. */
export const MAX_PREVIEW_CSV_FILES = 64;

/** Upload ids of the tree's CSV nodes, each once, in first-seen order. */
export function distinctCsvIds(tree: InputFileDesc): string[] {
  const ids = new Set<string>();
  const walk = (n: InputFileDesc) => {
    if (n.fileSenseType === 'CSV_FILE') ids.add(n.uploadId);
    for (const c of n.relatedFiles ?? []) walk(c);
  };
  walk(tree);
  return [...ids];
}

/**
 * The areas CSVs of a tree, each distinct upload read (`read`) and checked once: a bad row is CSV_INVALID with its line
 * numbers. In a file that is not `kept` (not yet a file of the model) a colour of several areas is CSV_COLOR_DUPLICATE;
 * a kept one is taken as it is, so that a model stored with such a file can still be edited. Returns uploadId → text.
 */
export async function readCsvs(
  tree: InputFileDesc,
  files: ReadonlyMap<string, { readonly fileName: string }>,
  read: (uploadId: string) => Promise<Buffer>,
  kept: ReadonlySet<string> = new Set(),
): Promise<Result<Map<string, string>, AppError>> {
  const csvText = new Map<string, string>();
  for (const uploadId of distinctCsvIds(tree)) {
    const fileName = files.get(uploadId)?.fileName ?? uploadId;
    const text = decodeText(await read(uploadId));
    const parsed = text === null ? null : parseAreasCsv(text);
    if (text === null || parsed === null || parsed.errors.length > 0)
      return err({
        code: 'CSV_INVALID',
        params: { fileName, lines: parsed === null ? [1] : parsed.errors.map((e) => e.line) },
      });
    const duplicates = kept.has(uploadId) ? null : duplicateAreaColors(parsed.areas);
    if (duplicates !== null && duplicates.colors.length > 0) {
      const listed = duplicates.colors.map((d) => `${d.color} (${d.names.join('; ')})`).join(', ');
      const areas = duplicates.more ? `${listed}, …` : listed;
      return err({ code: 'CSV_COLOR_DUPLICATE', params: { fileName, areas } });
    }
    csvText.set(uploadId, text);
  }
  return ok(csvText);
}

/** The stored tree (`ModelDocument.files`) of an input tree over its uploads. */
export function storedTree(
  tree: InputFileDesc,
  files: ReadonlyMap<string, { readonly fileName: string; readonly size?: number }>,
): ModelFileNode {
  const stored = (n: InputFileDesc): ModelFileNode => {
    const size = files.get(n.uploadId)?.size;
    return {
      id: n.uploadId,
      name: n.name?.normalize('NFC') ?? files.get(n.uploadId)?.fileName ?? null,
      senseType: n.fileSenseType,
      relatedFiles: (n.relatedFiles ?? []).map(stored),
      ...(size === undefined ? {} : { size }),
    };
  };
  return stored(tree);
}
