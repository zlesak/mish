import { describe } from 'vitest';
import { itEnforcesSearchTextMaxLength } from '../../shared/search-text.fixture';
import { listQuerySchema } from './quiz';

describe('quiz.yaml SearchText (zlesak/mish#391)', () => {
  itEnforcesSearchTextMaxLength('quiz.yaml', 'listQuizzes', listQuerySchema);
});
