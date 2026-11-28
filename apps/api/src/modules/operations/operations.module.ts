import { Module } from '@nestjs/common';
import { OperationEvents } from './operation-events';
import { OperationLoader } from './operation.loader';
import { OperationsController } from './operations.controller';
import { OperationsService } from './operations.service';

// The `operations` module (ADR 0001, glossary): the shared resource of long operations. Other modules start operations
// and register their kinds through OperationsService (imported from index.ts only, AR-03).
@Module({
  controllers: [OperationsController],
  providers: [OperationsService, OperationLoader, OperationEvents],
  exports: [OperationsService],
})
export class OperationsModule {}
