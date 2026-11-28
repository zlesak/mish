import { Controller, Get } from '@nestjs/common';

// GET /api/health, the probe nginx and compose use (infra/, W2): {"status":"UP"}. Placeholder liveness only; the real
// live/ready endpoints with Mongo/Keycloak/clamd checks come with @mish/service-kit (#17, W4) and keep this format.
@Controller('health')
export class HealthController {
  @Get()
  check(): { status: 'UP' } {
    return { status: 'UP' };
  }
}
