import { Injectable } from '@nestjs/common';
import { ModelsService } from './models.service';

/**
 * AN-5 (analytics, problem areas of a model, AN-028): the current owner of a model. Any state, no authorization.
 * `null` = no such model (or a malformed id). A port of its own, not a method of `ModelsPublicApi`, so the fakes of that
 * API in other modules' tests stay as they are (like `ModelAreaNames`).
 */
export abstract class ModelOwnerSource {
  abstract getOwner(modelId: string): Promise<{ readonly ownerId: string | null } | null>;
}

@Injectable()
export class ModelOwnerSourceImpl extends ModelOwnerSource {
  constructor(private readonly models: ModelsService) {
    super();
  }

  override async getOwner(modelId: string): Promise<{ readonly ownerId: string | null } | null> {
    const doc = await this.models.get(modelId);
    return doc === null ? null : { ownerId: doc.ownerId };
  }
}
