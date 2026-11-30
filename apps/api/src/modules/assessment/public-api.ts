/**
 * Public API of `assessment` for other modules (AR-03). Only the erasure hook for now: retention and erasure of results
 * and attempts are decided with the data protection officer in M4 (#110, ADR 0006 R49). The interface exists now so the
 * erasure operation has one place to call; until #110 lands it refuses loudly instead of half-erasing exam results.
 */
export abstract class AssessmentPublicApi {
  /** Erases the attempts and results of `sub` (#110). */
  abstract erase(sub: string): Promise<void>;
}

export class AssessmentPublicApiImpl extends AssessmentPublicApi {
  erase(): Promise<void> {
    return Promise.reject(new Error('assessment.erase is not implemented before #110 (M4)'));
  }
}
