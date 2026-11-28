import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { HealthService, Public, type Readiness } from '@mish/service-kit';

/**
 * Probes, without authentication. GET /api/health stays {"status":"UP"}: the compose healthcheck and the smoke test
 * (infra/, W2) depend on it. live = the process answers (restart it if not); ready = Mongo and Keycloak answer (send
 * traffic only then), 503 otherwise.
 */
@Controller('health')
@Public()
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  check(): { status: 'UP' } {
    return { status: 'UP' };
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
