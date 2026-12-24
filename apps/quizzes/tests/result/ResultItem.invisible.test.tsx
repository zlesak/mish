// @vitest-environment jsdom
// A result graded before invisible characters stopped counting (#739) may hold an open answer made of them only.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { I18nextProvider } from '@mish/i18n';
import { ResultItem } from '../../src/result/ResultItem';
import { loadI18n } from '../render';
import { result } from '../player/fakeApi';

afterEach(cleanup);

it('an open answer of invisible characters only reads as an empty answer', async () => {
  const i18n = await loadI18n();
  const item = result().items[2]!;
  render(
    <I18nextProvider i18n={i18n}>
      <ResultItem item={{ ...item, answer: { type: 'OPEN_TEXT', text: '\u200B\u00AD' } }} number={3} total={6} />
    </I18nextProvider>,
  );
  expect(screen.getByText(i18n.t('quiz-player:result.emptyAnswer'))).toBeTruthy();
});
