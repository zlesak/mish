import { describe } from 'vitest';
import { itEnforcesSearchTextMaxLength } from '../../shared/search-text.fixture';
import { listQuerySchema } from './model';

describe('model.yaml SearchText (zlesak/mish#391)', () => {
  itEnforcesSearchTextMaxLength('model.yaml', 'listModels', listQuerySchema);
});
