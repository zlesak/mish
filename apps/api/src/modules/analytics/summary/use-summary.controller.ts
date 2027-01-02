import { Controller, Get } from '@nestjs/common';
import { Operation } from '@mish/service-kit';
import type { UseSummary } from './use-summary';
import { UseSummaryService } from './use-summary.service';

/** docs/api/analytics.yaml `getUseSummary` (`analytics.read-use-summary`, admin only). Anonymous counts. */
@Controller('analytics')
export class UseSummaryController {
  constructor(private readonly summaries: UseSummaryService) {}

  @Get('use-summary')
  @Operation('getUseSummary')
  get(): Promise<UseSummary> {
    return this.summaries.summary();
  }
}
