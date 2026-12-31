import { z } from 'zod';
import { MAX_FILE_BYTES } from '@mish/model-files';
import { MAX_UPLOAD_DURATION_S } from '../../shared/request-limit';

/**
 * The models module's own settings (KD-05: validated once). clamd is reached inside the compose network
 * (infra/compose.yaml service `clamd`, port 3310); its limits are in docs/runbooks/local-stack.md.
 */
export const modelsOptionsSchema = z.object({
  CLAMD_HOST: z.string().min(1).default('clamd'),
  CLAMD_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
  /** A whole scan of a 150 MB file (measured times in the runbook), milliseconds. */
  CLAMD_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(120_000),
  /** How long an unused upload stays in the staging area before the cleanup removes it (AS-06), hours. */
  MODEL_UPLOAD_TTL_H: z.coerce
    .number()
    .int()
    .min(1)
    .max(24 * 30)
    .default(24),
  /**
   * Longest an upload request may take, seconds; a slower one is cut and its partial file deleted. Must stay below the
   * cleanup's in-flight threshold (6 h, cleanup.ts), so the cleanup never touches an upload still in progress.
   */
  MODEL_UPLOAD_MAX_DURATION_S: z.coerce.number().int().min(10).max(MAX_UPLOAD_DURATION_S).default(3600),
  /** Upper bound of one file, bytes (nfr.md: 150 MB). Lower only in tests. */
  MODEL_UPLOAD_MAX_BYTES: z.coerce.number().int().min(1).max(MAX_FILE_BYTES).default(MAX_FILE_BYTES),
  /**
   * CONVERT step (ADR 0005 R29, runbook): longest conversion, milliseconds, counted from the request (the wait for the
   * one conversion slot included), so it stays below the queue's job timeout (10 min) and an over-long conversion ends
   * as a warning, not as a failed processing. 120 s: a 150 MB OBJ takes ~3 s on the dev Mac, ~10 s expected on the
   * small VM (ADR 0002); 120 s leaves ~10× headroom, and a pathological file holds the single slot (and, with the
   * default QUEUE_MODEL_PROCESSING_CONCURRENCY 1, the model-processing queue) for at most 2 minutes.
   */
  MODEL_CONVERSION_TIMEOUT_MS: z.coerce.number().int().min(1).max(540_000).default(120_000),
  /**
   * V8 heap of the conversion worker (`resourceLimits.maxOldGenerationSizeMb`), MB. At least 64: a worker given only
   * 1–2 MB fails while its isolate starts, which aborts the WHOLE process (Node, measured in M2-12), not just the worker.
   */
  MODEL_CONVERSION_MAX_HEAP_MB: z.coerce.number().int().min(64).max(4096).default(256),
  /**
   * Every ArrayBuffer the conversion may hold (typed arrays, wasm memory, the writer's copies: all charged before they
   * are allocated; the heap limit does not cover them), MB. 512 keeps the worker under ~0.9 GB (budget + heap 256 +
   * young 32 + ~60 code and wasm), within the app's 0.5–1 GB of ADR 0002. A 150 MB OBJ of a real-world density
   * converts (runbook); a crafted denser one ends RESOURCE_LIMIT with the original kept.
   */
  MODEL_CONVERSION_MAX_MEMORY_MB: z.coerce.number().int().min(1).max(8192).default(512),
  /**
   * A GLB larger than this is not re-coded (`unchanged`, served as uploaded; ADR 0005 R28: a GLB on input is only
   * optimised). Re-coding needs up to ~17× the file (DEVCR-M2-12 round 3b, G3), so 32 MB stays within the budget.
   */
  MODEL_CONVERSION_GLB_RECODE_MAX_MB: z.coerce.number().int().min(1).max(150).default(32),
  /**
   * The storage the models' files may take, GB: the 200 GB disk of ADR 0002 (docs/nfr.md "Obsah"). Nothing is refused
   * by it; the daily cleanup of older trees warns when the older trees of all models take more than 10 % of it
   * (MOD-028, R89).
   */
  MODELS_STORAGE_BUDGET_GB: z.coerce.number().int().min(1).max(100_000).default(200),
});
export type ModelsOptions = z.output<typeof modelsOptionsSchema>;

export const MODELS_OPTIONS = Symbol('mish.models.options');
export const VIRUS_SCANNER = Symbol('mish.models.virus-scanner');

/**
 * Who may own content (ADR 0005 R32, #113): a known user with the teacher role. ModelsModule provides it from the
 * `users` module (UsersPublicApi.isTeacher); changeModelOwner answers 422 OWNER_NOT_TEACHER for anyone else.
 */
export abstract class OwnerDirectory {
  abstract isTeacher(sub: string): Promise<boolean>;
}
