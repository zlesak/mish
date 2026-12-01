import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Request } from 'express';
import { ProblemException, type Principal, type ResourceFacts, type ResourceLoader } from '@mish/service-kit';
import { idSchema, previousFileIds } from './model';
import { ModelsService } from './models.service';
import { AttemptSnapshotFiles } from './ports';

/**
 * checkOrder step "load" for /models/{modelId}/**: owner (D6), published/draft (D7: a student's draft is 404 through
 * the matrix `denyAs`). `not-in-use` is a write-step condition (W7-B, service-kit README): reported true here, the
 * conditional delete decides it and answers 409 MODEL_IN_USE to whoever may delete.
 *
 * `attempt-snapshot` (FILE-028, R64, S8) only for a download of a file that is in an OLDER tree of this model and not in
 * its current one: true when an attempt or result of the caller has exactly this file in its snapshot of this model
 * (`AttemptSnapshotFiles`, implemented by `assessment`). A file of another model or of no tree never gets it, and
 * without the port it is false (fail closed).
 */
@Injectable()
export class ModelLoader implements ResourceLoader {
  constructor(
    private readonly models: ModelsService,
    @Optional() @Inject(AttemptSnapshotFiles) private readonly snapshots?: AttemptSnapshotFiles,
  ) {}

  async load(request: Request, principal: Principal): Promise<ResourceFacts | undefined> {
    const id = idSchema.safeParse(request.params['modelId']);
    // MOD-013: a malformed id is an input error, a well-formed unknown one is not found.
    if (!id.success)
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'modelId', code: 'PATTERN' }] });
    const doc = await this.models.get(id.data);
    if (doc === null) return undefined;
    const fileId = request.params['fileId'];
    const olderFile =
      typeof fileId === 'string' && !doc.fileIds.includes(fileId) && previousFileIds(doc).includes(fileId);
    const snapshot =
      olderFile && this.snapshots !== undefined
        ? await this.snapshots.hasSnapshotFile(principal.sub, id.data, fileId)
        : false;
    return {
      entity: doc,
      ownerId: doc.ownerId,
      conditions: {
        published: doc.state === 'published',
        draft: doc.state === 'draft',
        'not-in-use': true,
        'attempt-snapshot': snapshot,
      },
      audit: { type: 'model', id: id.data, name: doc.name },
    };
  }
}
