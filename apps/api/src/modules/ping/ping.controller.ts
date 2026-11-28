import { Controller, Get } from '@nestjs/common';
import { PingService } from './ping.service';

@Controller('ping')
export class PingController {
  // Injected by type through decorator metadata; no @Inject token on purpose (see vitest.config.mts).
  constructor(private readonly pingService: PingService) {}

  @Get()
  ping(): { pong: true } {
    return this.pingService.ping();
  }
}
