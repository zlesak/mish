// One conversion, fed chunk by chunk (ADR 0005 R28). The worker (worker.ts) wraps it; nothing here knows about threads,
// Mongo or Nest. Erasable TypeScript only (see obj-geometry.ts).
import { geometryToGlb, optimizeGlb } from './glb.ts';
import { planGlb } from './glb-precheck.ts';
import { InvalidModelError, MemoryBudget, MemoryBudgetError, ObjGeometryBuilder } from './obj-geometry.ts';

export type SourceKind = 'obj' | 'glb';

/** Why a conversion did not produce a file (common.yaml `ModelConversionFailureReason`). */
export type ConversionFailureReason = 'TIMEOUT' | 'RESOURCE_LIMIT' | 'INVALID_FILE' | 'ERROR';

export interface ConversionStats {
  readonly inputBytes: number;
  readonly outputBytes: number;
  readonly vertices: number | null;
  readonly triangles: number | null;
  readonly peakBudgetBytes: number;
}

export type SessionResult =
  | { readonly kind: 'converted'; readonly glb: Uint8Array; readonly stats: ConversionStats }
  | { readonly kind: 'unchanged'; readonly stats: ConversionStats; readonly reason?: string }
  | {
      readonly kind: 'failed';
      readonly reason: ConversionFailureReason;
      readonly detail: string;
      /** The budget's peak before the failure (for the guard test: memory used ≤ charged + constant). */
      readonly peakBudgetBytes?: number;
    };

export interface SessionOptions {
  readonly kind: SourceKind;
  /** Budget of the typed arrays and buffers the conversion holds (`resourceLimits` caps only the V8 heap). */
  readonly maxMemoryBytes: number;
  /** Name of the mesh and node in the GLB. */
  readonly name: string;
  /**
   * A GLB larger than this is not re-coded (`unchanged`, served as uploaded; R28: a GLB on input is only optimised).
   * The writer needs up to ~17× a GLB's size (DEVCR-M2-12 round 3b, G3), and a large GLB gains little.
   */
  readonly glbRecodeMaxBytes: number;
}

export interface ConversionSession {
  feed(chunk: Uint8Array): void;
  finish(): Promise<SessionResult>;
}

export function failureOf(e: unknown): Extract<SessionResult, { kind: 'failed' }> {
  if (e instanceof MemoryBudgetError) return { kind: 'failed', reason: 'RESOURCE_LIMIT', detail: e.message };
  if (e instanceof RangeError && /allocation|Array buffer/i.test(e.message))
    return { kind: 'failed', reason: 'RESOURCE_LIMIT', detail: e.message };
  if (e instanceof InvalidModelError) return { kind: 'failed', reason: 'INVALID_FILE', detail: e.message };
  return { kind: 'failed', reason: 'ERROR', detail: e instanceof Error ? e.message : String(e) };
}

export function createSession(options: SessionOptions): ConversionSession {
  const budget = new MemoryBudget(options.maxMemoryBytes);
  let inputBytes = 0;
  let error: unknown = null;

  if (options.kind === 'obj') {
    const builder = new ObjGeometryBuilder(budget);
    const decoder = new TextDecoder('utf-8', { fatal: false });
    return {
      feed(chunk) {
        if (error !== null) return;
        inputBytes += chunk.byteLength;
        try {
          if (chunk.includes(0)) throw new InvalidModelError('binary data in an OBJ');
          builder.feed(decoder.decode(chunk, { stream: true }));
        } catch (e) {
          error = e;
        }
      },
      async finish() {
        try {
          if (error !== null) throw error;
          builder.feed(decoder.decode());
          const geometry = builder.finish();
          const glb = await geometryToGlb(geometry, options.name, budget);
          return {
            kind: 'converted',
            glb,
            stats: {
              inputBytes,
              outputBytes: glb.byteLength,
              vertices: geometry.vertexCount,
              triangles: geometry.triangleCount,
              peakBudgetBytes: budget.peakBytes,
            },
          };
        } catch (e) {
          return { ...failureOf(e), peakBudgetBytes: budget.peakBytes };
        }
      },
    };
  }

  // GLB: the whole file is needed to parse it.
  const parts: Uint8Array[] = [];
  let tooLarge = false;
  const stats = (outputBytes: number) => ({
    inputBytes,
    outputBytes,
    vertices: null,
    triangles: null,
    peakBudgetBytes: budget.peakBytes,
  });
  return {
    feed(chunk) {
      if (error !== null) return;
      inputBytes += chunk.byteLength;
      if (tooLarge) return;
      if (inputBytes > options.glbRecodeMaxBytes) {
        // Not re-coded: nothing more is kept (the rest of the file is only counted).
        tooLarge = true;
        for (const p of parts) budget.give(p.byteLength);
        parts.length = 0;
        return;
      }
      try {
        budget.take(chunk.byteLength);
        parts.push(chunk);
      } catch (e) {
        error = e;
        parts.length = 0;
      }
    },
    async finish() {
      try {
        if (error !== null) throw error;
        if (tooLarge)
          return {
            kind: 'unchanged',
            stats: stats(inputBytes),
            reason: `GLB over ${options.glbRecodeMaxBytes} bytes is not re-coded`,
          };
        budget.take(inputBytes); // the joined copy
        const source = new Uint8Array(inputBytes);
        let offset = 0;
        for (const p of parts) {
          source.set(p, offset);
          offset += p.byteLength;
        }
        parts.length = 0;
        budget.give(inputBytes); // the chunks are gone
        // Everything gltf-transform will allocate for this file, reading and writing (MAJOR-1, round 3b), checked
        // BEFORE it reads anything; or not re-coded at all (an extension outside the allowlist, too many images).
        const plan = planGlb(source);
        if (plan.kind === 'unchanged') return { kind: 'unchanged', stats: stats(inputBytes), reason: plan.reason };
        try {
          budget.take(plan.chargeBytes);
        } catch (e) {
          // NIT-7: re-coding a GLB is only an optimisation, and the original renders fine: a plan over the budget
          // (rare incompressible 1–2 byte data) is served as uploaded, with no warning. An OBJ has no such fallback.
          if (!(e instanceof MemoryBudgetError)) throw e;
          return { kind: 'unchanged', stats: stats(inputBytes), reason: 'the re-code plan exceeds the memory budget' };
        }
        const result = await optimizeGlb(source);
        return result.kind === 'optimized'
          ? { kind: 'converted', glb: result.glb, stats: stats(result.glb.byteLength) }
          : { kind: 'unchanged', stats: stats(inputBytes), reason: 'already Meshopt, or not smaller re-coded' };
      } catch (e) {
        return { ...failureOf(e), peakBudgetBytes: budget.peakBytes };
      }
    },
  };
}
