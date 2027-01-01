// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { DataNoticeText } from '../../src/dataNotice/DataNoticeText';

// #1003, AN-070: each role is told only what is true for it; the objection is a student's (AN-012).
let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'study'] });
});
afterEach(cleanup);

const t = (key: string) => i18n.t(`study:notice.${key}`);
const paragraphs = () => Array.from(document.querySelectorAll('p'), (p) => p.textContent);

describe('what each role is told about the data on learning', () => {
  it.each([
    ['student', ['student.results', 'student.analytics', 'student.objection']],
    ['teacher', ['staff.teacher', 'staff.own']],
    ['admin', ['staff.admin', 'staff.own']],
  ] as const)('%s', (kind, keys) => {
    render(
      <I18nextProvider i18n={i18n}>
        <DataNoticeText kind={kind} />
      </I18nextProvider>,
    );
    expect(paragraphs()).toEqual(keys.map(t));
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});
