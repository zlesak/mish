import { vi } from 'vitest';
import type { OperationsService } from '../../src/modules/operations';

/**
 * The next `times` final writes of a job attempt fail, as when Mongo is lost at that moment (#566). Writes without a
 * job (the dead-letter path, a cancel of a queued operation) get through.
 */
export function failFinalWrite(operations: OperationsService, times = 1) {
  const service = operations as unknown as { finish(...args: unknown[]): Promise<boolean> };
  const finish = service.finish.bind(service);
  let left = times;
  return vi.spyOn(service, 'finish').mockImplementation(async (...args) => {
    if (args[3] !== undefined && left > 0) {
      left--;
      throw new Error('mongo is down');
    }
    return finish(...args);
  });
}
