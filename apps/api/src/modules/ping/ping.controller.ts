import { Controller, Get } from '@nestjs/common';
import { Public } from '@mish/service-kit';
import { PingService } from './ping.service';

@Controller('ping')
export class PingController {
  // Injected by type through decorator metadata; no @Inject token on purpose (see vitest.config.mts).
  constructor(private readonly pingService: PingService) {}

  // Not a contract operation and returns no data, so it is public like the health probes.
  @Get()
  @Public()
  ping(): { pong: true } {
    return this.pingService.ping();
  }
}
