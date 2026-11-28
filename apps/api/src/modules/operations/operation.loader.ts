import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ProblemException, type ResourceFacts, type ResourceLoader } from '@mish/service-kit';
import { operationIdSchema } from './operation';
import { OperationsService } from './operations.service';

/**
 * checkOrder step "load" for /operations/{operationId}/**: the facts the matrix needs. `initiator` comes from
 * initiatorId (the kit derives it). `cancellable` is reported true here on purpose (decision W7-B, permissions.yaml
 * conditions.cancellable): the guard decides only *who* may cancel, and the state check happens atomically in the cancel
 * write, which answers 409 OPERATION_FINISHED instead of 403.
 */
@Injectable()
export class OperationLoader implements ResourceLoader {
  constructor(private readonly operations: OperationsService) {}

  async load(request: Request): Promise<ResourceFacts | undefined> {
    const id = operationIdSchema.safeParse(request.params['operationId']);
    if (!id.success) {
      throw new ProblemException({
        code: 'REQUEST_INVALID',
        errors: [{ parameter: 'operationId', code: 'PATTERN' }],
      });
    }
    const op = await this.operations.get(id.data);
    if (op === null) return undefined;
    return {
      entity: op,
      initiatorId: op.initiatorId,
      conditions: { cancellable: true },
      audit: { type: 'operation', id: op._id },
    };
  }
}
