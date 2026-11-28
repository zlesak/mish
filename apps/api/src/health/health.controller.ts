import { Controller, Get, Inject, Res } from '@nestjs/common';
import type { Response } from 'express';
import { HealthService, Public, type Readiness } from '@mish/service-kit';
import { RELEASE_COMMIT } from '../version/release-commit';

/**
 * Probes, without authentication. GET /api/health is {"status":"UP","version":"<git SHA>"}: the compose healthcheck
 * and the smoke test (infra/, W2) read `status`, the deploy (infra/deploy/verify.sh, W11) compares `version` with the
 * release it deployed. It is the only probe nginx lets through from outside; live and ready answer 404 there. live = the process answers (restart it if not); ready = Mongo and Keycloak answer (send
 * traffic only then), 503 otherwise.
 */
@Controller('health')
@Public()
export class HealthController {
  constructor(
    private readonly health: HealthService,
    @Inject(RELEASE_COMMIT) private readonly commit: string,
  ) {}

  @Get()
  check(): { status: 'UP'; version: string } {
    return { status: 'UP', version: this.commit };
  }

  @Get('live')
  live(): { status: 'UP' } {
    return { status: 'UP' };
  }

  @Get('ready')
  async ready(@Res({ passthrough: true }) res: Response): Promise<Readiness> {
    const readiness = await this.health.readiness();
    if (readiness.status !== 'UP') res.status(503);
    return readiness;
  }
}
