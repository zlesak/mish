import { describe } from 'vitest';
import { itEnforcesSearchTextMaxLength } from '../../shared/search-text.fixture';
import { listQuerySchema } from './chapter';

describe('chapter.yaml SearchText (zlesak/mish#391)', () => {
  itEnforcesSearchTextMaxLength('chapter.yaml', 'listChapters', listQuerySchema);
});
