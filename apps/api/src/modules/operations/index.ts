// Public API of the `operations` module (AR-03). Other modules start operations and register what a kind does through
// OperationsService; everything else in this folder is internal.
export { OperationsModule } from './operations.module';
export {
  OperationCancelledError,
  OperationFailedError,
  OperationsService,
  type OperationContext,
  type OperationFailure,
  type OperationKindDefinition,
  type OperationOutcome,
} from './operations.service';
export { SCAN_RETRY, scanStep } from './scan-step';
export {
  operationLocation,
  toView,
  type OperationKind,
  type OperationResource,
  type OperationState,
  type OperationView,
} from './operation';
