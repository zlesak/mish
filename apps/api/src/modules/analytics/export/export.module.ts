import { Module } from '@nestjs/common';
import { OperationsModule } from '../../operations';
import { ExportCleanup } from './cleanup';
import { LearningExportController, LearningExportLoader } from './export.controller';
import { LearningExportService } from './export.service';

/**
 * The research export (AN-9, ADR 0008 R80): the operation kind `analytics-export`, its two routes and the cleanup of
 * its files. A module of its own beside `AnalyticsModule` (global, used by producers, imports nothing): this one needs
 * the operations module, so only app.module imports it.
 */
@Module({
  imports: [OperationsModule],
  controllers: [LearningExportController],
  providers: [LearningExportService, LearningExportLoader, ExportCleanup],
})
export class LearningExportModule {}
