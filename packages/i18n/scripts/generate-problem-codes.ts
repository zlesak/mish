// Writes src/generated/problem-codes.ts from ProblemCode in docs/api/common.yaml (KD-02). check:i18n fails when the
// committed file differs from what this script would write.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readProblemCodes, renderProblemCodesModule } from './catalog-check.ts';
import { defaultRepoRoot, generatedProblemCodesPath } from './files.ts';

const codes = readProblemCodes(readFileSync(path.join(defaultRepoRoot, 'docs/api/common.yaml'), 'utf8'));
writeFileSync(path.join(defaultRepoRoot, generatedProblemCodesPath), renderProblemCodesModule(codes));
console.log(`${generatedProblemCodesPath}: ${codes.length} codes`);
