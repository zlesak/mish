import { Controller, Get, Header } from '@nestjs/common';
import { Public } from '@mish/service-kit';
import { SummaryService, type PublicSummary } from './summary.service';

@Controller('summary')
export class SummaryController {
  constructor(private readonly summary: SummaryService) {}

  // Public (matrix `public:`, docs/api/summary.yaml, NAV-008): the same three numbers for everyone, so the token is not
  // read and the browser and nginx may keep the answer for as long as the server does (SUMMARY_TTL_MS).
  @Get()
  @Public('getPublicSummary')
  @Header('Cache-Control', 'public, max-age=60')
  get(): Promise<PublicSummary> {
    return this.summary.get();
  }
}
