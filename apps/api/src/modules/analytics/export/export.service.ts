import { Readable } from 'node:stream';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ObjectId, type MongoClient } from 'mongodb';
import {
  AuditLog,
  KIT_AUDIT,
  KIT_CONFIG,
  KIT_MONGO,
  type AppConfig,
  type LearningStatement,
  noteIdempotentWrite,
} from '@mish/service-kit';
import { pipeToUpload } from '../../../shared/gridfs-upload';
import { OperationsService, type OperationContext, type OperationView } from '../../operations';
import { objectors } from '../exclusions';
import { STATEMENTS_COLLECTION } from '../statements';
import { scopeFilter, type ExportScope } from './export-input';
import {
  deleteExportFile,
  EXPORT_TTL_MS,
  exportFileLocation,
  exportFileName,
  exportsBucket,
  type ExportFileMetadata,
} from './export-store';
import { createXapiMapper } from './xapi';

export const EXPORT_KIND = 'analytics-export';
/** common.yaml LearningExportResult. */
export interface LearningExportResult {
  readonly statementCount: number;
  readonly expiresAt: string;
}

const PROGRESS_EVERY = 1_000;

/**
 * startLearningExport and the job of the operation `analytics-export` (ADR 0008 R80, AN-060…AN-063, AUD-010).
 *
 * The request (admin only, the guard) validates the period, starts the operation and writes the audit
 * `analytics.export` (initiator, period, filter, number of records – no content). The job streams the scope's
 * statements from a cursor through the xAPI mapper into one GridFS file, line by line, never all in memory; one export
 * at a time per process (concurrency 1), so a large export cannot take the worker from the other kinds.
 *
 * The export key lives only in the mapper this job run creates (xapi.ts): it is not in the payload, the operation, the
 * file or a log. A retried run makes a new key and a new file and discards the partial one, so one file never mixes
 * two keys.
 */
@Injectable()
export class LearningExportService implements OnModuleInit {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_CONFIG) private readonly config: AppConfig,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
    private readonly operations: OperationsService,
  ) {}

  onModuleInit(): void {
    this.operations.registerKind<ExportScope>(EXPORT_KIND, {
      cancellable: true,
      concurrency: 1,
      maxAttempts: 3,
      // A year of statements (~2 M, nfr.md) streams in minutes; the bound only stops a stuck run.
      timeoutMs: 30 * 60_000,
      run: (ctx) => this.run(ctx),
    });
  }

  /** Activity IRIs start here (events.md); without ANALYTICS_EXPORT_ORIGIN the public origin of the issuer. */
  private origin(): string {
    return this.config.ANALYTICS_EXPORT_ORIGIN ?? new URL(this.config.OIDC_ISSUER).origin;
  }

  async start(initiatorId: string, scope: ExportScope): Promise<OperationView> {
    // The audited count is of the records the export will contain: without the objectors (AN-052). A failed read of
    // the objection list fails the request (500, fail closed), like the aggregates.
    const db = this.mongo.db();
    const count = await db
      .collection<LearningStatement>(STATEMENTS_COLLECTION)
      .countDocuments(scopeFilter(scope, await objectors(db)));
    const session = this.mongo.startSession();
    let view: OperationView;
    try {
      view = await session.withTransaction(async () => {
        const started = await this.operations.start(session, { kind: EXPORT_KIND, initiatorId, input: scope });
        await noteIdempotentWrite(session, { id: started.id });
        return started;
      });
    } finally {
      await session.endSession();
    }
    const filter =
      scope.quizId !== undefined
        ? { type: 'quiz', id: scope.quizId }
        : scope.chapterId !== undefined
          ? { type: 'chapter', id: scope.chapterId }
          : undefined;
    this.audit.record({
      action: 'analytics.export',
      outcome: 'success',
      userId: initiatorId,
      entity: { type: 'learning-export', id: view.id },
      scope: { from: scope.from, to: scope.to, ...(filter === undefined ? {} : { filter }), count },
    });
    return view;
  }

  private async run(ctx: OperationContext<ExportScope>) {
    const scope = ctx.payload;
    const statements = ctx.db.collection<LearningStatement>(STATEMENTS_COLLECTION);
    // Read once per run, before the file is opened: an objection taken after this point applies to the next export.
    // If it cannot be read the run throws here (fail closed): no file, the queue retries, then the operation fails.
    const filter = scopeFilter(scope, await objectors(ctx.db));
    const total = await statements.countDocuments(filter);
    await ctx.progress(0, 'EXPORTING');
    const op = await this.operations.get(ctx.operationId);
    const mapper = createXapiMapper(this.origin());
    const fileId = new ObjectId();
    const metadata: ExportFileMetadata = { operationId: ctx.operationId };
    const upload = exportsBucket(ctx.db).openUploadStreamWithId(fileId, exportFileName(op?.created ?? new Date()), {
      metadata,
    });
    let statementCount = 0;
    let read = 0;
    const progress = (percent: number) => ctx.progress(percent);
    async function* lines(): AsyncGenerator<string> {
      // Sorted by time on the TTL index of `ts`: no in-memory sort, the cursor streams in batches.
      const cursor = statements.find(filter, { batchSize: 500 }).sort({ ts: 1 }).hint({ ts: 1 });
      try {
        for await (const statement of cursor) {
          ctx.signal.throwIfAborted();
          for (const x of mapper.map(statement)) {
            statementCount++;
            yield `${JSON.stringify(x)}\n`;
          }
          if (++read % PROGRESS_EVERY === 0 && total > 0)
            await progress(Math.min(99, Math.floor((read * 100) / total)));
        }
      } finally {
        await cursor.close();
      }
    }
    try {
      await pipeToUpload(upload, Readable.from(lines()), [], { signal: ctx.signal });
    } catch (e) {
      // A cancelled, timed-out or failed run leaves no file (and a retry starts over with a new key). pipeToUpload
      // settles the chunk insert in flight first, so the delete removes every chunk (#502).
      await deleteExportFile(ctx.db, fileId);
      throw e;
    }
    const written = upload.gridFSFile?.uploadDate ?? new Date();
    const result: LearningExportResult = {
      statementCount,
      expiresAt: new Date(written.getTime() + EXPORT_TTL_MS).toISOString(),
    };
    return {
      resource: {
        type: 'learning-export' as const,
        id: fileId.toHexString(),
        location: exportFileLocation(ctx.operationId),
      },
      result,
    };
  }
}
