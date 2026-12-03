import { Module } from '@nestjs/common';
import { AssessmentModule } from '../../assessment';
import { ChaptersModule } from '../../chapters';
import { ModelsModule } from '../../models';
import { LearningIngestController } from './ingest.controller';
import { LearningIngestService } from './ingest.service';
import { LEARNING_LIMIT_DEFAULTS, LEARNING_LIMITS, LearningRateLimit, type LearningLimits } from './rate-limit';

/**
 * Browser learning events (T2, AN-7): the route, the limits and the object checks through the public APIs of the
 * modules that own the objects (`chapters`, `models`, `assessment`; AR-03, one-way: none of them imports analytics).
 */
@Module({
  imports: [ChaptersModule, ModelsModule, AssessmentModule],
  controllers: [LearningIngestController],
  providers: [
    { provide: LEARNING_LIMITS, useValue: LEARNING_LIMIT_DEFAULTS },
    {
      provide: LearningRateLimit,
      inject: [LEARNING_LIMITS],
      useFactory: (limits: LearningLimits) => new LearningRateLimit(limits),
    },
    LearningIngestService,
  ],
})
export class LearningIngestModule {}
