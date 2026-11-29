import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ProblemException, type ResourceFacts, type ResourceLoader } from '@mish/service-kit';
import { idSchema } from './model';
import { ModelsService } from './models.service';

/**
 * checkOrder step "load" for /models/{modelId}/**: owner (D6), published/draft (D7: a student's draft is 404 through
 * the matrix `denyAs`). `not-in-use` is a write-step condition (W7-B, service-kit README): reported true here, the
 * conditional delete decides it and answers 409 MODEL_IN_USE to whoever may delete.
 */
@Injectable()
export class ModelLoader implements ResourceLoader {
  constructor(private readonly models: ModelsService) {}

  async load(request: Request): Promise<ResourceFacts | undefined> {
    const id = idSchema.safeParse(request.params['modelId']);
    // MOD-013: a malformed id is an input error, a well-formed unknown one is not found.
    if (!id.success)
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'modelId', code: 'PATTERN' }] });
    const doc = await this.models.get(id.data);
    if (doc === null) return undefined;
    return {
      entity: doc,
      ownerId: doc.ownerId,
      conditions: { published: doc.state === 'published', draft: doc.state === 'draft', 'not-in-use': true },
      audit: { type: 'model', id: id.data, name: doc.name },
    };
  }
}
