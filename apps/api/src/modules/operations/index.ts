// Public API of the `operations` module (AR-03). Other modules start operations and register what a kind does through
// OperationsService; everything else in this folder is internal.
export { OperationsModule } from './operations.module';
export {
  OperationCancelledError,
  OperationFailedError,
  OperationsService,
  type OperationContext,
  type OperationKindDefinition,
} from './operations.service';
export {
  operationLocation,
  type OperationKind,
  type OperationResource,
  type OperationState,
  type OperationView,
} from './operation';
