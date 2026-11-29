import { z } from 'zod';
import { MAX_FILE_BYTES } from '@mish/model-files';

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
  MODEL_UPLOAD_MAX_DURATION_S: z.coerce
    .number()
    .int()
    .min(10)
    .max(5 * 3600)
    .default(3600),
  /** Upper bound of one file, bytes (nfr.md: 150 MB). Lower only in tests. */
  MODEL_UPLOAD_MAX_BYTES: z.coerce.number().int().min(1).max(MAX_FILE_BYTES).default(MAX_FILE_BYTES),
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
