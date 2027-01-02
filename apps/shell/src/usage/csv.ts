import type { UseSummary } from '@mish/api-client/analytics';
import type { useTranslation } from '@mish/i18n';

type T = ReturnType<typeof useTranslation<'usage'>>['t'];

/** The rows of the content table, for the page and the file. */
export const contentRows = (content: UseSummary['content'], t: T) => [
  { name: t('usage:content.chapters'), ...content.chapters },
  { name: t('usage:content.models'), ...content.models },
  { name: t('usage:content.quizzes'), ...content.quizzes },
  { name: t('usage:content.courses'), ...content.courses },
];

/** Czech Excel: cells by semicolons, lines by CRLF. A cell a spreadsheet would run as a formula starts with `'`. */
const cell = (value: string | number): string => {
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[";\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/** The same numbers and the same limits as the page (#1061), with a BOM so that the accents are read. */
export function summaryCsv(data: UseSummary, t: T, month: (value: string) => string, at: string): string {
  const min = data.minStudents;
  const fewer = t('usage:fewer', { min });
  const figure = (status: string, value: number | null) =>
    status === 'shown' ? (value ?? '') : status === 'few' ? fewer : t('usage:withheld');
  const rows: (string | number)[][] = [
    [t('usage:title')],
    [t('usage:period', { from: month(data.fromMonth), to: month(data.toMonth), at })],
    [t('usage:limit', { min })],
    [],
    [t('usage:content.title'), t('usage:content.published'), t('usage:content.drafts')],
    ...contentRows(data.content, t).map((c) => [c.name, c.published, c.drafts]),
    [],
    [t('usage:months.month'), t('usage:months.lastRequest'), t('usage:months.quizStudents')],
    ...data.months.map((m) => [month(m.month), m.lastRequestPeople, m.quizStudents ?? fewer]),
    [t('usage:months.hint')],
    [],
    [t('usage:attempts.title'), figure(data.attempts.status, data.attempts.count)],
    [],
    [t('usage:chapters.title')],
    [t('usage:chapters.name'), t('usage:chapters.students')],
    ...data.readChapters.chapters.map((c) => [c.name, c.students]),
    ...(data.readChapters.chapters.length === 0 ? [[t('usage:chapters.empty', { min })]] : []),
    ...(data.readChapters.recording ? [] : [[t('usage:chapters.off')]]),
    [],
    [t('usage:courses.title')],
    [
      t('usage:courses.name'),
      t('usage:courses.students'),
      t('usage:courses.attempts'),
      t('usage:courses.averageColumn'),
    ],
    ...data.courses.rows.map((c) => [
      c.name,
      figure(c.status, c.students),
      figure(c.status, c.attempts),
      figure(c.status, c.averagePercent),
    ]),
    ...(data.courses.truncated ? [[t('usage:courses.truncated')]] : []),
    ...(data.courses.rows.some((c) => c.status === 'withheld') || data.attempts.status === 'withheld'
      ? [[t('usage:withheldHint', { min })]]
      : []),
  ];
  return `\uFEFF${rows.map((row) => row.map(cell).join(';')).join('\r\n')}\r\n`;
}

/** `souhrn-uzivani-2027-01-02.csv`: the day it was counted, in Prague. */
export const csvFileName = (stem: string, computedAt: string) =>
  `mish-${stem}-${new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(new Date(computedAt))}.csv`;

export function downloadCsv(name: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
