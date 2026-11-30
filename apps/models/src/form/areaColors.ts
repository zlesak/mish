// The #43 colour check from the form's side: which texture + CSV pairs to check, running one check in a worker, and
// the hook that keeps the results for the Kontrola panel and the publish dialog. Warnings only; when the browser
// cannot run the check (no Worker or OffscreenCanvas) the form simply has no colour warnings, the server does not
// check colours either.
import { useEffect, useMemo, useRef, useState } from 'react';
import { baseName, type FileFinding } from '@mish/model-files';
import type { AreaColorRequest, AreaColorResponse } from './areaColors.core';
import { LARGE_TEXTURE_PX } from './checks';
import type { FileEntry, FormFinding } from './files';

/** A worker that does not answer in time is stopped; the form then shows no colour warnings for the pair. */
export const COLOR_CHECK_TIMEOUT_MS = 30_000;

export interface ColorPair {
  /** Texture key + CSV key: a removed and dropped-again file is a new pair. */
  readonly key: string;
  readonly texture: FileEntry;
  readonly csv: FileEntry;
}

const usable = (entry: FileEntry) => entry.status !== 'invalid' && entry.check.errors.length === 0;

/**
 * Pairs to check: a valid areas CSV and the image of the same base name (FILE-012), right after the drop (before the
 * upload ends). Only images whose header gives a size within LARGE_TEXTURE_PX: that is the decoding bound.
 */
export function colorPairs(entries: readonly FileEntry[]): ColorPair[] {
  const pairs: ColorPair[] = [];
  for (const csv of entries) {
    if (!usable(csv) || csv.check.type !== 'csv') continue;
    const texture = entries.find(
      (e) =>
        usable(e) &&
        (e.check.type === 'jpeg' || e.check.type === 'png') &&
        baseName(e.file.name) === baseName(csv.file.name),
    );
    const size = texture?.check.dimensions;
    if (!texture || !size || Math.max(size.width, size.height) > LARGE_TEXTURE_PX) continue;
    pairs.push({ key: `${texture.key}|${csv.key}`, texture, csv });
  }
  return pairs;
}

export type RunColorCheck = (request: AreaColorRequest) => Promise<FileFinding[] | null>;

/** Starts the worker. `new URL` stays a statement of its own (pluginIsolatedWorkers, see TextureManager). */
function startWorker(): Worker {
  const url = new URL('./areaColors.worker.ts', import.meta.url);
  return new Worker(url);
}

/** One check in a fresh worker; null when the browser cannot run it, it fails or it takes too long. */
export const runInWorker: RunColorCheck = (request) =>
  new Promise((resolve) => {
    if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return resolve(null);
    let worker: Worker;
    try {
      worker = startWorker();
    } catch {
      return resolve(null);
    }
    const done = (result: FileFinding[] | null) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(() => done(null), COLOR_CHECK_TIMEOUT_MS);
    worker.onmessage = (event: MessageEvent<AreaColorResponse>) =>
      done('findings' in event.data ? event.data.findings : null);
    worker.onerror = () => done(null);
    worker.postMessage(request);
  });

async function checkPair(pair: ColorPair, run: RunColorCheck): Promise<FileFinding[] | null> {
  try {
    const size = pair.texture.check.dimensions!;
    const csvText = await pair.csv.file.slice().text();
    return await run({ texture: pair.texture.file.slice(), csvText, width: size.width, height: size.height });
  } catch {
    return null;
  }
}

/**
 * The colour warnings of the current pairs as Kontrola findings (about the CSV file). A pair is checked once; the
 * results of pairs that are gone are not shown.
 */
export function useAreaColorChecks(entries: readonly FileEntry[], run: RunColorCheck = runInWorker): FormFinding[] {
  const [results, setResults] = useState<ReadonlyMap<string, FileFinding[]>>(() => new Map());
  const startedRef = useRef(new Set<string>());
  const mountedRef = useRef(true);
  const pairs = useMemo(() => colorPairs(entries), [entries]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // Runs on every change of the entries (upload progress too); a pair already started is skipped.
  useEffect(() => {
    for (const pair of pairs) {
      if (startedRef.current.has(pair.key)) continue;
      startedRef.current.add(pair.key);
      void checkPair(pair, run).then((findings) => {
        if (mountedRef.current && findings) setResults((old) => new Map(old).set(pair.key, findings));
      });
    }
  }, [pairs, run]);
  return pairs.flatMap((pair) =>
    (results.get(pair.key) ?? []).map((finding) => ({
      ...finding,
      params: { ...finding.params, texture: pair.texture.label },
      fileKey: pair.csv.key,
      fileName: pair.csv.file.name,
    })),
  );
}
