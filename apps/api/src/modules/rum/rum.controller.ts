import { Body, Controller, Headers, HttpCode, Post } from '@nestjs/common';
import { Public, ZodBody } from '@mish/service-kit';
import { RequireFlag } from '../flags';
import { browserOf } from './browser';
import { rumBatchSchema, type RumBatch } from './rum.schema';
import { RumService } from './rum.service';

@Controller('rum')
export class RumController {
  constructor(private readonly rum: RumService) {}

  // Public (matrix `public:`, R23): sendBeacon sends no Authorization, and errors happen before login. Limits: 8 kB
  // body (configure-app), global cap (RumRateLimit), strict schema (ZodBody), the `rum` kill switch (RequireFlag).
  @Post()
  @Public('ingestRumEvents')
  @RequireFlag('rum')
  @HttpCode(204)
  ingest(@Body(new ZodBody(rumBatchSchema)) batch: RumBatch, @Headers('user-agent') userAgent?: string): void {
    this.rum.record(batch, browserOf(userAgent));
  }
}
