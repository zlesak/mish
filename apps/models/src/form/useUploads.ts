import { useCallback, useEffect, useRef, useState } from 'react';
import { isApiError, uploadFile } from '@mish/api-client';
import type { Operation } from '@mish/api-client/operations';
import type { FileCheckResult } from '@mish/api-client/models';
import { uploadIdsOf, type InputFileDesc } from '@mish/model-files';
import { checkFollower, type CheckFollower } from './checkFollower';
import { checkPickedFile, type LocalCheck } from './checks';
import {
  afterSave,
  conflictFor,
  defaultLabel,
  failedNamesakes,
  takingOver,
  textureOf,
  type Conflict,
  type FileEntry,
  type GlbTextureMode,
} from './files';
import { isTooSlow } from './fileText';

export const UPLOAD_URL = '/api/models/uploads';

/** How the teacher answered a conflict dialog. */
export type ConflictAnswer = 'replace' | 'keep' | 'additional';

export interface PendingConflict {
  conflict: Conflict;
  fileName: string;
  answer: (choice: ConflictAnswer) => void;
}

const newKey = () => crypto.randomUUID();

/** A picked file whose check in the browser has not ended: listed, and waited for like an upload. */
export interface PickedEntry {
  readonly key: string;
  readonly file: File;
}

/** A check that takes longer is given up (a file that stopped being readable): the files behind it wait for it. */
export const CHECK_LIMIT_MS = 60_000;

/** The check of `file`; undefined when the file was removed meanwhile, unreadable when it does not end in time. */
function checked(file: File, signal: AbortSignal): Promise<LocalCheck | undefined> {
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', removed);
    };
    const done = (check: LocalCheck | undefined) => {
      stop();
      resolve(check);
    };
    const removed = () => done(undefined);
    const timer = setTimeout(
      () => done({ type: null, errors: [{ code: 'FILE_UNREADABLE', severity: 'error' }], warnings: [] }),
      CHECK_LIMIT_MS,
    );
    signal.addEventListener('abort', removed);
    checkPickedFile(file).then(done, (error: unknown) => {
      stop();
      reject(error);
    });
  });
}

/** What the hook talks to; replaceable in tests. */
export interface UploadDeps {
  upload: typeof uploadFile;
  follower: CheckFollower;
  /** Waits between automatic retries of a rate-limited upload. */
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

const abortableSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });
const defaultDeps: UploadDeps = { upload: uploadFile, follower: checkFollower, sleep: abortableSleep };

/**
 * nginx's upload zone (30 r/min, burst 40, infra/nginx) answers 429 when a teacher uploads more files at once than it
 * allows, and 503 when the app is briefly away: both pass. The upload is repeated by itself after these delays, then
 * the row offers "Zkusit znovu" (DEVCR-M2-7 R2-1).
 */
export const RETRY_DELAYS_MS = [2_000, 5_000, 10_000] as const;
const isBusy = (error: unknown) => isApiError(error) && (error.status === 429 || error.status === 503);

/**
 * The files of the upload form and their uploads (ADR 0005 R30): every dropped file is checked in the browser first
 * (checks.ts), a conflict is asked about (second model, same name, GLB with its own textures), then the file is
 * uploaded on its own with progress (XHR, `uploadFile`) and its `file-check` operation followed (checkFollower: a few
 * SSE streams at a time, polling beyond them) until the server says clean, blocked (malware) or refused. A broken
 * upload is retried for that one file. Removing or replacing a file aborts its upload and check. The files stay in
 * the form while the session is renewed (W10): uploads wait for the re-login and go on.
 */
export function useUploads(
  deps: UploadDeps = defaultDeps,
  initial: readonly FileEntry[] = [],
  initialMode: GlbTextureMode = 'undecided',
) {
  // #244: the edited model's stored files start as entries (clean, never uploaded); new files join them. A stored GLB
  // that keeps its own texture starts in `additional` (DEVCR MAJOR-1).
  const [entries, setEntries] = useState<readonly FileEntry[]>(initial);
  const [mode, setMode] = useState<GlbTextureMode>(initialMode);
  const [conflict, setConflict] = useState<PendingConflict | null>(null);
  const [picked, setPicked] = useState<readonly PickedEntry[]>([]);
  /** The row of the file that stays after the last answered question: it takes the focus (#821). */
  const [settled, setSettled] = useState<{ key: string }>();
  const entriesRef = useRef(entries);
  const modeRef = useRef(mode);
  /** One controller per file: removing or replacing it aborts its upload, re-login wait and check. */
  const controllersRef = useRef(new Map<string, AbortController>());
  const depsRef = useRef(deps);
  const queueRef = useRef(Promise.resolve());

  useEffect(() => {
    entriesRef.current = entries;
    modeRef.current = mode;
    depsRef.current = deps;
  });
  useEffect(() => {
    const controllers = controllersRef.current;
    return () => {
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
    };
  }, []);

  const patch = useCallback((key: string, change: Partial<FileEntry>) => {
    setEntries((all) => {
      const next = all.map((e) => (e.key === key ? { ...e, ...change } : e));
      entriesRef.current = next;
      return next;
    });
  }, []);

  const unpick = useCallback((key: string) => setPicked((all) => all.filter((p) => p.key !== key)), []);

  const drop = useCallback((key: string) => {
    controllersRef.current.get(key)?.abort();
    controllersRef.current.delete(key);
    // #262: the answer about a GLB's own textures belongs to that model file; the next model file is asked afresh.
    const removed = entriesRef.current.find((e) => e.key === key);
    if (removed && removed.status !== 'invalid' && (removed.check.type === 'glb' || removed.check.type === 'obj')) {
      modeRef.current = 'undecided';
      setMode('undecided');
    }
    setEntries((all) => {
      const next = all.filter((e) => e.key !== key);
      entriesRef.current = next;
      return next;
    });
  }, []);

  /** "Odebrat": removing a replacement, clean or not, brings back the stored file it was to replace. */
  const remove = useCallback(
    (key: string) => {
      const at = entriesRef.current.findIndex((e) => e.key === key);
      const removed = entriesRef.current[at];
      drop(key);
      unpick(key);
      if (!removed?.replaced) return;
      // A choice made of the replacement is the returning file's.
      const back = { ...removed.replaced, tookPlaceOf: [key, ...(removed.tookPlaceOf ?? [])] };
      if (back.restoreMode) {
        modeRef.current = back.restoreMode;
        setMode(back.restoreMode);
      }
      setEntries((all) => {
        const next = all.toSpliced(at, 0, back);
        entriesRef.current = next;
        return next;
      });
    },
    [drop, unpick],
  );

  const upload = useCallback(
    async (entry: FileEntry) => {
      controllersRef.current.get(entry.key)?.abort();
      const controller = new AbortController();
      controllersRef.current.set(entry.key, controller);
      const { signal } = controller;
      const { upload: send, follower, sleep } = depsRef.current;
      patch(entry.key, { status: 'uploading', progress: 0, problem: undefined, delayed: false });
      try {
        const attempt = () =>
          send<Operation>({
            url: UPLOAD_URL,
            file: entry.file as unknown as Blob,
            fileName: entry.file.name,
            headers: { 'Idempotency-Key': entry.idempotencyKey },
            onProgress: (sent, total) =>
              patch(entry.key, { progress: total > 0 ? Math.min(99, Math.round((sent / total) * 100)) : 0 }),
            signal,
          });
        let operation: Operation | undefined;
        for (let retry = 0; operation === undefined; retry++) {
          try {
            operation = await attempt();
          } catch (error) {
            // Rate limit or a brief outage: the same upload (same Idempotency-Key) again after a pause.
            if (!isBusy(error) || retry >= RETRY_DELAYS_MS.length || signal.aborted) throw error;
            await sleep(RETRY_DELAYS_MS[retry]!, signal);
            if (signal.aborted) return;
          }
        }
        if (signal.aborted) return;
        patch(entry.key, { status: 'checking', progress: 100 });
        const final = await follower.watch(operation.id, signal, (state) =>
          patch(entry.key, { delayed: state.progress?.step === 'VIRUS_SCAN_DELAYED' }),
        );
        if (final === undefined || signal.aborted) return;
        if (final.state === 'succeeded') {
          const result = final.result as FileCheckResult | null | undefined;
          if (result?.uploadId) return patch(entry.key, { status: 'clean', uploadId: result.uploadId });
        }
        const code = (final.error as { code?: string } | null | undefined)?.code;
        patch(entry.key, { status: code === 'MALWARE_DETECTED' ? 'blocked' : 'rejected', problem: final.error });
      } catch (error) {
        if (signal.aborted) return;
        // A refusal of the upload itself (413, 422, 403) is final for this file. A 401 (the re-login was closed), a
        // rate limit that outlasted the automatic retries (429), a connection too slow for the server, and anything
        // else (network, 5xx) may be retried with "Zkusit znovu".
        if (
          isApiError(error) &&
          !isTooSlow(error) &&
          error.status >= 400 &&
          error.status < 500 &&
          error.status !== 401 &&
          error.status !== 429
        )
          patch(entry.key, { status: 'rejected', problem: error });
        else patch(entry.key, { status: 'interrupted', problem: error });
      }
    },
    [patch],
  );

  const ask = (pending: Omit<PendingConflict, 'answer'>) =>
    new Promise<ConflictAnswer>((resolve) =>
      setConflict({
        ...pending,
        answer: (choice) => {
          setConflict(null);
          resolve(choice);
        },
      }),
    );

  /** One dropped file: check, resolve its conflict, add, upload. Files are handled one after another. */
  const addOne = async ({ key, file }: PickedEntry, signal: AbortSignal) => {
    const check = await checked(file, signal);
    if (check === undefined) return;
    let candidate: FileEntry = {
      key,
      file,
      check,
      status: check.errors.length > 0 ? 'invalid' : 'uploading',
      progress: 0,
      idempotencyKey: newKey(),
      label: defaultLabel(file.name),
    };
    // A replacement takes its predecessor's place: the first picture is the main texture, so the order matters.
    let at = Infinity;
    // A refused or failed file of the same name gives way without a question; what else is there is asked about.
    const spent = failedNamesakes(entriesRef.current, file.name);
    const others = () => entriesRef.current.filter((e) => !spent.some((old) => old.key === e.key));
    const found = conflictFor(others(), candidate, modeRef.current);
    const choice = found ? await ask({ conflict: found, fileName: file.name }) : undefined;
    // Keeping what is there, also by closing the question (#827): the new file is not added.
    if (found && choice === 'keep') {
      setSettled({ key: (found.kind === 'glb-textures' ? found.model : found.existing).key });
      return unpick(key);
    }
    const old = spent[0];
    if (old) {
      at = entriesRef.current.findIndex((e) => e.key === old.key);
      candidate = takingOver(candidate, old);
      // The answer about a GLB's own texture holds for the corrected model file too.
      // By the name: an empty or unreadable file says no type, and the answer goes on to the next try.
      const isModel = /\.(glb|obj)$/i.test(file.name);
      if (isModel && modeRef.current !== 'undecided') candidate = { ...candidate, answer: modeRef.current };
    }
    if (found) {
      if (found.kind === 'glb-textures') {
        const next = choice === 'additional' ? 'additional' : 'replace';
        modeRef.current = next;
        setMode(next);
      } else {
        const { existing } = found;
        at = others().findIndex((e) => e.key === existing.key);
        const type = candidate.check.type;
        // A stored model takes along the mode "Odebrat" is to bring back.
        const stored = existing.stored
          ? found.kind === 'second-model'
            ? { ...existing, restoreMode: modeRef.current }
            : existing
          : existing.replaced;
        const { uploadId, standsFor = [] } = existing;
        if (stored) candidate = { ...candidate, replaced: stored };
        candidate = { ...candidate, standsFor: uploadId ? [uploadId, ...standsFor] : standsFor };
        const before = [existing.key, ...(existing.tookPlaceOf ?? []), ...(candidate.tookPlaceOf ?? [])];
        candidate = { ...candidate, tookPlaceOf: before };
        if (found.kind === 'second-model')
          // The answer in force; one given earlier holds while there is nothing to ask about.
          candidate = { ...candidate, answer: modeRef.current === 'undecided' ? existing.answer : modeRef.current };
        if (type === 'png' || type === 'jpeg') {
          // The replacement keeps the name for students; the areas file follows it (`replaced`).
          candidate = { ...candidate, label: existing.label };
        } else if (type === 'csv') {
          const texture = textureOf(existing);
          if (texture) candidate = { ...candidate, csvOf: texture };
        }
        drop(existing.key);
      }
    }
    for (const one of spent) drop(one.key);
    // `drop` asks a new model file afresh; one with a texture of its own keeps the answer given before (#805).
    const answered = candidate.answer;
    if (answered && candidate.check.type === 'glb' && (candidate.check.embeddedTextures ?? 0) > 0) {
      modeRef.current = answered;
      setMode(answered);
    }
    // At once too: the next file is judged against it, maybe before React has run the update.
    entriesRef.current = entriesRef.current.toSpliced(at, 0, candidate);
    setEntries((all) => {
      const next = all.toSpliced(at, 0, candidate);
      entriesRef.current = next;
      return next;
    });
    unpick(key);
    if (found) setSettled({ key });
    if (candidate.status !== 'invalid') void upload(candidate);
  };

  const add = (files: readonly File[]) => {
    for (const file of files) {
      const entry = { key: newKey(), file };
      // Removing the file while it is checked aborts it here.
      const controller = new AbortController();
      controllersRef.current.set(entry.key, controller);
      setPicked((all) => [...all, entry]);
      queueRef.current = queueRef.current
        .then(() => addOne(entry, controller.signal))
        .catch((error: unknown) => {
          unpick(entry.key);
          console.error('[models] adding a file failed', (error as Error).name);
        });
    }
  };

  /** "Zkusit znovu": the one file again, with a new Idempotency-Key (the old upload never completed). */
  const retry = useCallback(
    (key: string) => {
      const entry = entriesRef.current.find((e) => e.key === key);
      if (!entry) return;
      const again = { ...entry, idempotencyKey: newKey() };
      patch(key, { idempotencyKey: again.idempotencyKey });
      void upload(again);
    },
    [patch, upload],
  );

  const setLabel = useCallback((key: string, label: string) => patch(key, { label }), [patch]);

  /** Every uploaded file once more: a create uses its uploads up, so another one needs new ones. */
  const sendAgain = () => {
    for (const entry of entriesRef.current) if (entry.status === 'clean' && entry.uploadId) retry(entry.key);
  };

  /**
   * The form stays after a save that stored `tree`, built from `sent` (files.ts afterSave). Returns what the author
   * has to hear about: stored files the save did not keep, which leave the form, and sent files removed from the form
   * meanwhile, which the next save removes from the model.
   */
  const saved = useCallback((sent: readonly FileEntry[], tree: InputFileDesc) => {
    const kept = new Set(uploadIdsOf(tree));
    const held = entriesRef.current;
    const released = held.filter((e) => e.stored && !kept.has(e.uploadId!));
    const removed = sent.filter(
      (e) =>
        !e.stored &&
        kept.has(e.uploadId!) &&
        !held.some((h) => h.uploadId === e.uploadId || h.standsFor?.includes(e.uploadId!)),
    );
    setEntries((all) => {
      const next = afterSave(all, sent, tree);
      entriesRef.current = next;
      return next;
    });
    return { released, removed };
  }, []);

  return { entries, picked, mode, conflict, settled, add, remove, retry, setLabel, sendAgain, saved };
}
