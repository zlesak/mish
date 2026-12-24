import { VirusScanUnavailableError, type ScanRetry } from '@mish/service-kit';
import type { OperationContext } from './operations.service';

/**
 * While the antivirus does not answer a job tries again at most a minute apart, so it goes on soon after the antivirus
 * is back (#723), for about half an hour: 33 attempts from 5 s take that long when it refuses the connection, and the
 * window ends it when it accepts and never answers.
 */
export const SCAN_RETRY: ScanRetry = { maxAttempts: 33, backoffMaxMs: 60_000, windowMs: 30 * 60_000 };

/**
 * The antivirus step of a job with what a form shows meanwhile: `VIRUS_SCAN`, and `VIRUS_SCAN_DELAYED` ("takes longer
 * than usual", #723) once the scanner has not answered or an earlier attempt of the job did not finish.
 */
export async function scanStep<T>(
  context: Pick<OperationContext<unknown>, 'attempt' | 'progress'>,
  scan: () => Promise<T>,
): Promise<T> {
  await context.progress(5, context.attempt > 1 ? 'VIRUS_SCAN_DELAYED' : 'VIRUS_SCAN');
  try {
    return await scan();
  } catch (e) {
    if (e instanceof VirusScanUnavailableError) await context.progress(5, 'VIRUS_SCAN_DELAYED');
    throw e;
  }
}
