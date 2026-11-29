// Mutant of BUG 1 (real-model validation): `new Worker(new URL(…))` makes the worker an entry chunk of the federated
// build, and the federation runtime injected into it throws in the worker realm.
export function startWorker(): Worker {
  return new Worker(new URL('./echo.worker.ts', import.meta.url));
}
