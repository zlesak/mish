import { Controller, Get, Header, Inject } from '@nestjs/common';
import type { WebFlagValues } from '@mish/flags';
import type { ServerFlags } from '@mish/flags/server';
import { Public } from '@mish/service-kit';
import { FEATURE_FLAGS } from './tokens';

@Controller('flags')
export class FlagsController {
  constructor(@Inject(FEATURE_FLAGS) private readonly flags: ServerFlags) {}

  // Public (matrix `public:`, docs/api/flags.yaml): the same values for everyone, so the token is not read and the
  // answer may be cached; the flag only changes with a release or restart.
  @Get()
  @Public('getWebFlags')
  @Header('Cache-Control', 'public, max-age=60')
  get(): WebFlagValues {
    return this.flags.webValues();
  }
}
