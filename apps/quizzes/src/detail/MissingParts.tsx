// What keeps an unfinished draft from being published (QZ-071): the sentences of the editor's Kontrola, each leading to
// its place in the editor. Loaded only after a refused publish, with the editor's catalogue.
import { Link } from 'react-router';
import type { ProblemFieldError } from '@mish/api-client/quizzes';
import { useTranslation } from '@mish/i18n';
import { serverFindings } from '../editor/check';
import { findingText } from '../editor/findingText';
import { hrefs } from '../routes';

export default function MissingParts({
  errors,
  basePath,
  quizId,
}: {
  errors: readonly ProblemFieldError[];
  basePath: string;
  quizId: string;
}) {
  const { t } = useTranslation('quiz-editor');
  // Two places may read the same (two empty options of a question): said once, leading to the first.
  const parts = new Map<string, string>();
  for (const f of serverFindings(errors, 'QUIZ_INVALID')) {
    const text = findingText(t, f);
    if (!parts.has(text)) parts.set(text, f.pointer);
  }
  return (
    <ul>
      {[...parts].map(([text, field]) => (
        <li key={field}>
          <Link to={hrefs.edit(basePath, quizId)} state={{ field }}>
            {text}
          </Link>
        </li>
      ))}
    </ul>
  );
}
