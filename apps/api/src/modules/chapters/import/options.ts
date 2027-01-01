import { z } from 'zod';
import { IMPORT_LIMITS } from './limits';
import { MAX_UPLOAD_DURATION_S } from '../../../shared/request-limit';

/**
 * Settings of the Moodle import (KD-05: validated once). clamd is the same service as for model files (infra/compose.yaml
 * `clamd`); the import has its own client so the `chapters` module does not reach into `models` (AR-03).
 */
export const importOptionsSchema = z
  .object({
    CLAMD_HOST: z.string().min(1).default('clamd'),
    CLAMD_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
    CLAMD_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(120_000),
    /** Upper bound of the uploaded archive, bytes (150 MiB). Lower only in tests. */
    MOODLE_IMPORT_MAX_BYTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(IMPORT_LIMITS.archiveBytes)
      .default(IMPORT_LIMITS.archiveBytes),
    /** Longest an upload request may take, seconds (the cleanup's in-flight threshold is 6 h). */
    MOODLE_IMPORT_MAX_DURATION_S: z.coerce.number().int().min(10).max(MAX_UPLOAD_DURATION_S).default(3600),
    /**
     * Deadline of the conversion after VIRUS_SCAN (milliseconds): past it the import ends ARCHIVE_REJECTED tooComplex,
     * final, never retried (DEVCR-M2-11 F6). Below MOODLE_IMPORT_TIMEOUT_MS.
     */
    MOODLE_IMPORT_CONVERT_MS: z.coerce.number().int().min(1_000).max(600_000).default(60_000),
    /** Longest the conversion of one archive may run (operation timeout), milliseconds. */
    MOODLE_IMPORT_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(1_800_000).default(300_000),
  })
  // Otherwise a deterministic conversion would run into the job timeout and be retried 10× (DEVCR-M2-11 R2-NIT-1).
  .refine((o) => o.MOODLE_IMPORT_CONVERT_MS < o.MOODLE_IMPORT_TIMEOUT_MS, {
    error: 'MOODLE_IMPORT_CONVERT_MS must be below MOODLE_IMPORT_TIMEOUT_MS',
    path: ['MOODLE_IMPORT_CONVERT_MS'],
  });
export type ImportOptions = z.output<typeof importOptionsSchema>;

export const IMPORT_OPTIONS = Symbol('mish.chapters.import.options');
export const IMPORT_VIRUS_SCANNER = Symbol('mish.chapters.import.virus-scanner');
