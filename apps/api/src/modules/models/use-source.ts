import { Injectable } from '@nestjs/common';
import { countByState, type ContentCount } from '../../shared/content-count';
import { ModelsService } from './models.service';

/** #1061 (analytics, the administrator's summary of use): counts only. A port of its own. */
export abstract class ModelUseSource {
  abstract count(): Promise<ContentCount>;
}

@Injectable()
export class ModelUseSourceImpl extends ModelUseSource {
  constructor(private readonly models: ModelsService) {
    super();
  }

  override count(): Promise<ContentCount> {
    return countByState(this.models.models());
  }
}
