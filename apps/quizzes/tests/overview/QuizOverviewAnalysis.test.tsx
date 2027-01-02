// @vitest-environment jsdom
// AN-5 in the quiz overview (ADR 0008 R75 points 1 and 4; AN-020…AN-024, AN-029): "Kvalita otázek" with the discrimination
// in words, the details of a question (wrong answers with the option's own text, the matrix of chosen areas), and
// "Studium a výsledek". Every figure is a table cell, the colour of an area is also written, the bars repeat numbers, and a
// figure the API withheld is explained instead of shown as zero.
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, warmUp } from '../render';
import { fakeApi, json, problem, type Handler } from '../results/fakeResultsApi';

const band = (from: number, count: number) => ({ fromPercent: from, toPercent: from + 10, count });
const base = {
  quizId: 'q1',
  quizName: 'Kosti stehna',
  attemptCount: 14,
  studentCount: 12,
  averagePercentage: 62.5,
  analysisBasis: 'first-attempt',
  distribution: Array.from({ length: 10 }, (_, i) => band(i * 10, 0)),
};
const questions = [
  {
    questionId: 'k1',
    number: 1,
    questionText: 'Která kost je nejdelší?',
    type: 'SINGLE_CHOICE',
    options: [
      { itemId: 'o-1', text: 'Holenní' },
      { itemId: 'o-2', text: 'Stehenní' },
    ],
    resultCount: 14,
    correctShare: 0.83,
    unansweredShare: 0.03,
    firstCorrectShare: 0.5,
    firstUnansweredShare: 0.1,
    discrimination: 0.41,
    timedOutShare: 0.05,
    wrongAnswers: [
      { kind: 'item', itemId: 'o-1', count: 4 },
      { kind: 'item', itemId: 'o-unknown-zzzzzz', count: 1 },
    ],
  },
  {
    questionId: 'k2',
    number: 2,
    questionText: 'Označte hlavici',
    type: 'TEXTURE_CLICK',
    resultCount: 12,
    correctShare: 0.25,
    unansweredShare: 0.5,
    firstCorrectShare: 0.25,
    firstUnansweredShare: 0.5,
    discrimination: -0.2,
    timedOutShare: 0,
    wrongAnswers: [],
    areaConfusion: [
      { chosenAreaId: 'a-lalok', areaName: 'Lalok', count: 5 },
      { chosenAreaId: 'a-gone', areaName: null, count: 2 },
    ],
  },
  {
    questionId: 'k3',
    number: 3,
    questionText: 'Popište sval',
    type: 'OPEN_TEXT',
    resultCount: 12,
    correctShare: 0.4,
    unansweredShare: 0,
    firstCorrectShare: 0.4,
    firstUnansweredShare: 0,
    discrimination: 0.1,
    timedOutShare: 0,
    wrongAnswers: [{ kind: 'text', text: 'svalovina', count: 3 }],
  },
];
let overview: () => unknown;
let study: Handler;
const { spy, requests } = fakeApi({
  '/api/results/overview': () => json(overview()),
  '/api/analytics/quizzes/q1/study-impact': (url) => study(url),
});

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`quiz-results:${key}`, values);
beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  vi.stubGlobal('fetch', spy);
  await warmUp(i18n, '/quizzes/q1/results');
});
afterEach(() => {
  cleanup();
  spy.mockClear();
});
function setup(over: Record<string, unknown> = {}, qs: unknown[] = questions) {
  overview = () => ({ ...base, ...over, questions: qs });
  study = () => json({ quizId: 'q1', chapterId: 'c1', threshold: 0.8, readers: null, others: null });
}

describe('"Kvalita otázek"', () => {
  it('a row per question: success, discrimination with a word, unanswered and time ran out', async () => {
    setup();
    render(remote(i18n, '/quizzes/q1/results'));
    const table = await screen.findByRole('table', { name: t('overview.quality.caption') });
    const first = within(table)
      .getByText(/Která kost/)
      .closest('tr')!;
    expect(within(first).getByText(/50\s?%/)).toBeTruthy();
    expect(within(first).getByText(/0[,.]41/)).toBeTruthy();
    expect(within(first).getByText(new RegExp(t('overview.quality.level.good')))).toBeTruthy();
    expect(within(first).getByText(/10\s?%/)).toBeTruthy();
    expect(within(first).getByText(/5\s?%/)).toBeTruthy();
    const second = within(table)
      .getByText(/Označte hlavici/)
      .closest('tr')!;
    // a negative index is flagged in words, not by sign alone
    expect(within(second).getByText(new RegExp(t('overview.quality.level.negative').slice(0, 12)))).toBeTruthy();
    expect(screen.getByText(t('overview.quality.intro'))).toBeTruthy();
    // #320: the table scrolls at 320 px in a region named by the caption that the keyboard reaches
    const region = screen.getByRole('region', { name: t('overview.quality.caption') });
    expect(region.tabIndex).toBe(0);
    expect(region.contains(table)).toBe(true);
  });

  it('its success and unanswered are of the first attempts, the table by question of all attempts, each says so', async () => {
    setup();
    render(remote(i18n, '/quizzes/q1/results'));
    const row = async (name: string) =>
      within(await screen.findByRole('table', { name }))
        .getByText(/Která kost/)
        .closest('tr')!;
    const quality = await row(t('overview.quality.caption'));
    expect(within(quality).getByText(/^50\s?%$/)).toBeTruthy();
    expect(within(quality).getByText(/^10\s?%$/)).toBeTruthy();
    expect(within(quality).queryByText(/^(83|3)\s?%$/)).toBeNull();
    const all = await row(t('overview.questions.caption'));
    expect(within(all).getByText(/^83\s?%$/)).toBeTruthy();
    expect(within(all).getByText(/^3\s?%$/)).toBeTruthy();
    expect(screen.getByText(t('overview.questions.basis'))).toBeTruthy();
    expect(screen.getByText(t('overview.quality.basis', { count: 12 }))).toBeTruthy();
  });

  it('a question no first attempt contains has no shares in the quality table', async () => {
    setup({}, [
      {
        questionId: 'k9',
        questionText: 'Nová otázka',
        type: 'SINGLE_CHOICE',
        resultCount: 1,
        correctShare: 1,
        unansweredShare: 0,
      },
    ]);
    render(remote(i18n, '/quizzes/q1/results'));
    const table = await screen.findByRole('table', { name: t('overview.quality.caption') });
    const row = within(table)
      .getByText(/Nová otázka/)
      .closest('tr')!;
    // success, discrimination (12 students), unanswered and time ran out
    expect(within(row).getAllByText(t('overview.quality.notEnough'))).toHaveLength(4);
    expect(within(row).queryByText('–')).toBeNull();
    expect(within(row).queryByText(/%/)).toBeNull();
  });

  it('below 10 students the discrimination says "Zatím málo dat" instead of a number', async () => {
    setup(
      { studentCount: 7 },
      questions.map((q) => ({ ...q, discrimination: null })),
    );
    render(remote(i18n, '/quizzes/q1/results'));
    const table = await screen.findByRole('table', { name: t('overview.quality.caption') });
    expect(within(table).getAllByText(t('overview.quality.needsStudents', { count: 10 })).length).toBe(3);
  });

  it('the details of a choice question name the wrong option by its text, an unknown one neutrally; the question list is a disclosure', async () => {
    setup();
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1/results'));
    const open = await screen.findByRole('button', { name: t('overview.quality.expand', { number: 1 }) });
    expect(open.getAttribute('aria-expanded')).toBe('false');
    // no dangling reference while the detail row does not exist
    expect(open.hasAttribute('aria-controls')).toBe(false);
    await user.click(open);
    expect(open.getAttribute('aria-expanded')).toBe('true');
    expect(open.getAttribute('aria-controls')).toBeTruthy();
    const wrong = await screen.findByRole('table', { name: t('overview.quality.wrong.caption', { number: 1 }) });
    expect(await within(wrong).findByText(t('overview.quality.wrong.item', { text: 'Holenní' }))).toBeTruthy();
    expect(within(wrong).getByText(t('overview.quality.wrong.itemUnknown', { id: 'zzzzzz' }))).toBeTruthy();
    expect(within(wrong).getByText('4')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('overview.quality.collapse', { number: 1 }) }));
    expect(screen.queryByRole('table', { name: t('overview.quality.wrong.caption', { number: 1 }) })).toBeNull();
  });

  it('a changed question stands once per wording, the earlier one marked, each with its own options (ASM-080)', async () => {
    const now = { ...questions[0], wordingId: 'w2', earlierWording: false, analysedStudents: 7 };
    const before = {
      ...questions[0],
      wordingId: 'w1',
      earlierWording: true,
      questionText: 'Která kost je nejkratší?',
      options: [{ itemId: 'o-1', text: 'Lýtková' }],
      changed: ['CORRECT_ANSWER', 'OPTIONS'],
      analysedStudents: 4,
      wrongAnswers: [],
    };
    setup({}, [now, before, { ...questions[2], number: 2, wordingId: 'w3', earlierWording: false }]);
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1/results'));
    const quality = await screen.findByRole('table', { name: t('overview.quality.caption') });
    for (const table of [quality, screen.getByRole('table', { name: t('overview.questions.caption') })]) {
      const old = within(table).getByRole('rowheader', { name: /nejkratší/ });
      // The same number as the current wording, and it says that it is not that one.
      expect(old.textContent).toContain('1.');
      expect(old.textContent).toContain(t('overview.questions.earlier'));
      expect(old.textContent).toContain(
        t('overview.questions.changedParts', {
          parts: `${t('overview.questions.part.CORRECT_ANSWER')}, ${t('overview.questions.part.OPTIONS')}`,
        }),
      );
      const current = within(table).getByRole('rowheader', { name: /nejdelší/ });
      expect(current.textContent).not.toContain(t('overview.questions.earlier'));
      expect(within(table).getByRole('rowheader', { name: /sval/ }).textContent).toContain('2.');
    }
    expect(screen.getByText(t('overview.questions.changed'))).toBeTruthy();
    // The thresholds of a wording are its own students', not the quiz's 12.
    await user.click(
      screen.getByRole('button', {
        name: t('overview.quality.expandEarlier', { number: 1, wording: t('overview.questions.earlier') }),
      }),
    );
    expect(await screen.findByText(t('overview.quality.wrong.tooFew', { count: 5 }))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('overview.quality.expand', { number: 1 }) }));
    expect(await screen.findByText(t('overview.quality.wrong.item', { text: 'Holenní' }))).toBeTruthy();
    // The words of the options come with the overview: the quiz as it is now is never asked.
    expect(requests('/api/quizzes/q1')).toHaveLength(0);
  });

  it('several earlier wordings are numbered alike in the row, the button and the captions; each row opens alone', async () => {
    const errors = vi.spyOn(console, 'error');
    const row = (wordingId: string, over: Record<string, unknown> = {}) => ({
      ...questions[0],
      wordingId,
      earlierWording: true,
      ...over,
    });
    setup({}, [row('w3', { earlierWording: false }), row('w2'), row('w1')]);
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1/results'));
    const quality = await screen.findByRole('table', { name: t('overview.quality.caption') });
    const named = (version: number) => t('overview.questions.earlierNumbered', { version });
    for (const table of [quality, screen.getByRole('table', { name: t('overview.questions.caption') })]) {
      const marks = within(table)
        .getAllByRole('rowheader')
        .map((h) => h.textContent);
      expect(marks[1]).toContain(named(1));
      expect(marks[2]).toContain(named(2));
    }
    await user.click(
      screen.getByRole('button', { name: t('overview.quality.expandEarlier', { number: 1, wording: named(2) }) }),
    );
    expect(
      await screen.findByRole('table', {
        name: t('overview.quality.wrong.captionEarlier', { number: 1, wording: named(2) }),
      }),
    ).toBeTruthy();
    // Only the pressed wording's row opened: rows are told apart by their wording, not by the question.
    expect(screen.getAllByRole('button', { expanded: true })).toHaveLength(1);
    expect(errors.mock.calls.filter((c) => String(c[0]).includes('same key'))).toEqual([]);
    errors.mockRestore();
  });

  it('offers no details where there would be nothing in them: no first attempt, or a type without any', async () => {
    const { firstCorrectShare: _share, wrongAnswers: _wrong, ...unseen } = questions[0]!;
    const matching = { ...questions[2], number: 2, type: 'MATCHING', wrongAnswers: [] };
    setup({}, [unseen, matching, { ...questions[1], number: 3 }]);
    render(remote(i18n, '/quizzes/q1/results'));
    await screen.findByRole('table', { name: t('overview.quality.caption') });
    expect(screen.queryByRole('button', { name: t('overview.quality.expand', { number: 1 }) })).toBeNull();
    expect(screen.queryByRole('button', { name: t('overview.quality.expand', { number: 2 }) })).toBeNull();
    expect(screen.getByRole('button', { name: t('overview.quality.expand', { number: 3 }) })).toBeTruthy();
  });

  it('ASM-094: a wording that required diacritics says so, and the change is named', async () => {
    const first = { ...questions[0], type: 'OPEN_TEXT', options: undefined };
    setup({}, [
      { ...first, wordingId: 'w2', earlierWording: false },
      { ...first, wordingId: 'w1', earlierWording: true, requireDiacritics: true, changed: ['DIACRITICS'] },
    ]);
    render(remote(i18n, '/quizzes/q1/results'));
    await screen.findByRole('table', { name: t('overview.quality.caption') });
    expect(
      screen.getAllByText(t('overview.questions.changedParts', { parts: t('overview.questions.part.DIACRITICS') }), {
        exact: false,
      }).length,
    ).toBeGreaterThan(0);
    // once in the table of success and once in the table of quality, for the strict wording only
    expect(screen.getAllByText(t('overview.questions.strict'), { exact: false })).toHaveLength(2);
  });

  it('without a changed question nothing is said about wordings', async () => {
    setup();
    render(remote(i18n, '/quizzes/q1/results'));
    await screen.findByRole('table', { name: t('overview.quality.caption') });
    expect(screen.queryByText(t('overview.questions.changed'))).toBeNull();
  });

  it('an open question shows the text only the API released (>= 2 students)', async () => {
    setup();
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1/results'));
    await user.click(await screen.findByRole('button', { name: t('overview.quality.expand', { number: 3 }) }));
    const wrong = await screen.findByRole('table', { name: t('overview.quality.wrong.caption', { number: 3 }) });
    expect(within(wrong).getByText(t('overview.quality.wrong.text', { text: 'svalovina' }))).toBeTruthy();
  });

  it('the texture matrix is a table of area (by stable id, AN-065) and count; a gone area is said so; the bar repeats the count', async () => {
    setup();
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1/results'));
    await user.click(await screen.findByRole('button', { name: t('overview.quality.expand', { number: 2 }) }));
    const matrix = await screen.findByRole('table', { name: t('overview.quality.confusion.caption', { number: 2 }) });
    const rows = within(matrix).getAllByRole('row').slice(1);
    expect(within(rows[0]!).getByText('Lalok')).toBeTruthy();
    // the matrix carries no colour any more (a recolour keeps one row)
    expect(within(rows[0]!).getAllByRole('cell')).toHaveLength(2);
    expect(within(rows[0]!).getByText('5')).toBeTruthy();
    expect(within(rows[1]!).getByText(t('overview.quality.confusion.unknownArea'))).toBeTruthy();
    const meters = [...matrix.querySelectorAll('meter')];
    expect(meters.map((m) => m.getAttribute('value'))).toEqual(['5', '2']);
    for (const m of meters) expect(m.getAttribute('aria-hidden')).toBe('true');
    // a texture question has no wrong-answers table (it has the matrix)
    expect(screen.queryByRole('table', { name: t('overview.quality.wrong.caption', { number: 2 }) })).toBeNull();
  });

  it('below 5 students the details say why they are missing', async () => {
    setup(
      { studentCount: 4 },
      questions.map((q) => ({
        ...q,
        discrimination: null,
        wrongAnswers: [],
        areaConfusion: q.areaConfusion ? [] : undefined,
      })),
    );
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1/results'));
    await user.click(await screen.findByRole('button', { name: t('overview.quality.expand', { number: 1 }) }));
    expect(await screen.findByText(t('overview.quality.wrong.tooFew', { count: 5 }))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('overview.quality.expand', { number: 2 }) }));
    expect(await screen.findByText(t('overview.quality.confusion.tooFew', { count: 5 }))).toBeTruthy();
  });
});

describe('"Studium a výsledek"', () => {
  it('both groups as a table of count and a band of 5 points', async () => {
    setup();
    study = () =>
      json({
        quizId: 'q1',
        chapterId: 'c1',
        threshold: 0.8,
        readers: { count: 6, average: 70 },
        others: { count: 5, average: 55 },
      });
    render(remote(i18n, '/quizzes/q1/results'));
    const table = await screen.findByRole('table', { name: t('overview.study.caption') });
    const readers = within(table)
      .getByRole('rowheader', { name: t('overview.study.readers') })
      .closest('tr')!;
    expect(within(readers).getByText('6')).toBeTruthy();
    expect(within(readers).getByText(t('overview.study.band', { from: 70, to: 75 }))).toBeTruthy();
    const others = within(table)
      .getByRole('rowheader', { name: t('overview.study.others') })
      .closest('tr')!;
    expect(within(others).getByText(t('overview.study.band', { from: 55, to: 60 }))).toBeTruthy();
    const meters = [...table.querySelectorAll('meter')];
    expect(meters.map((m) => m.getAttribute('value'))).toEqual(['70', '55']);
    for (const m of meters) expect(m.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByText(t('overview.study.intro'))).toBeTruthy();
    // 320 px: the table scrolls inside its own wrapper, not the page (as the distribution table); #320: a region named by
    // the caption that the keyboard reaches
    const region = screen.getByRole('region', { name: t('overview.study.caption') });
    expect(region.tabIndex).toBe(0);
    expect(region.contains(table)).toBe(true);
  });

  it('a group below 5 (the API sends null) is "Zatím málo dat", no table, no zero', async () => {
    setup();
    render(remote(i18n, '/quizzes/q1/results'));
    expect(await screen.findByText(t('overview.study.notEnough'))).toBeTruthy();
    expect(screen.queryByRole('table', { name: t('overview.study.caption') })).toBeNull();
  });

  it('a quiz without a chapter says there is nothing to compare', async () => {
    setup();
    study = () => json({ quizId: 'q1', chapterId: null, threshold: 0.8, readers: null, others: null });
    render(remote(i18n, '/quizzes/q1/results'));
    expect(await screen.findByText(t('overview.study.noChapter'))).toBeTruthy();
  });

  it('a failure shows the error, not a table', async () => {
    setup();
    study = () => problem(403, 'NOT_PERMITTED');
    render(remote(i18n, '/quizzes/q1/results'));
    expect(await screen.findByText(t('overview.study.error'))).toBeTruthy();
    expect(screen.queryByRole('table', { name: t('overview.study.caption') })).toBeNull();
  });
});
