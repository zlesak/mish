// @vitest-environment jsdom
// One finished attempt as its student `bart` reads it (#70, R45–R47): the page shows the server's result and derives
// nothing of the key; correct answers only when the API sends `correctAnswer`.
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import type { QuizResult } from '@mish/api-client/assessment';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, loadI18n, remote, warmUp, testQueryClient } from '../render';
import { fakeApi, json, problem, result } from '../player/fakeApi';

const viewerProps = vi.hoisted(() => ({ last: null as null | Record<string, unknown> }));
vi.mock('@mish/3d-viewer', () => ({
  fromQuizModel: (
    model: { modelId: string },
    q: { textureId: string; letters: { letter: string; color: string }[] },
  ) => ({
    model: { id: model.modelId, url: 'x', textures: [{ id: q.textureId, url: 'y' }] },
    areas: q.letters.map((l) => ({ textureId: q.textureId, color: l.color, label: l.letter, letter: l.letter })),
    name: null,
  }),
  ModelViewer: (props: Record<string, unknown>) => {
    viewerProps.last = props;
    return <div data-testid="viewer" />;
  },
}));
await import('../../src/player/TextureScene');

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-player:${key}`, options);
const PATH = '/quizzes/results/r1';
const serve = (body: QuizResult | (() => Response)) =>
  vi.stubGlobal('fetch', fakeApi({ 'GET /api/results/r1': typeof body === 'function' ? body : () => json(body) }).api);
const goToQuestion = async (n: number, outcome: 'Correct' | 'Incorrect' | 'Unanswered') => {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: t(`result.step${outcome}`, { n }) }));
  return screen.findByRole('article');
};

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('bart-sub', ['student'], 'Bart')).restore();
  serve(result());
  await warmUp(i18n, PATH);
});
beforeEach(() => {
  // A browser with WebGL 2 (jsdom has none): what a question about areas says about the model (#724).
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ getExtension: () => null } as never);
  viewerProps.last = null;
});
afterEach(() => cleanup());

describe('result summary', () => {
  it('ASM-045: score, verbal grade, points and correct questions; the outcome of each in the numbers', async () => {
    serve(result({ percentage: 80, totalScore: 8, maxScore: 10 }));
    render(remote(i18n, PATH));
    expect(
      await screen.findByRole('heading', { level: 1, name: t('result.heading', { name: 'Kosti stehna' }) }),
    ).toBeTruthy();
    expect(screen.getByText('80 %')).toBeTruthy();
    expect(screen.getByText(t('result.grade.good'))).toBeTruthy();
    expect(screen.getByText(t('result.totalScoreValue', { score: 8, max: 10 }))).toBeTruthy();
    expect(screen.getByText(t('result.correctCountValue', { correct: 2, total: 6 }))).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: t('result.parts') });
    expect(
      within(nav)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual([
      t('result.summaryStep'),
      t('result.stepCorrect', { n: 1 }),
      t('result.stepIncorrect', { n: 2 }),
      t('result.stepCorrect', { n: 3 }),
      t('result.stepUnanswered', { n: 4 }),
      t('result.stepIncorrect', { n: 5 }),
      t('result.stepIncorrect', { n: 6 }),
    ]);
  });

  it('#1058: says that an attempt was handed in after the date, and only then', async () => {
    const [before] = t('result.lateNote', { date: '|' }).split('|');
    serve(result({ missedDueAt: '2026-11-20T12:00:00.000Z' }));
    render(remote(i18n, PATH));
    expect(await screen.findByText((text) => text.startsWith(before!) && text.includes('2026'))).toBeTruthy();
    cleanup();
    serve(result());
    render(remote(i18n, PATH));
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByText((text) => text.startsWith(before!))).toBeNull();
  });

  it('ASM-007: showing a result neither starts nor reads an attempt; 89.6 % reads "89 %" next to "good" (NIT-8)', async () => {
    const fake = fakeApi({
      'GET /api/results/r1': () => json(result({ percentage: 89.6, totalScore: 448, maxScore: 500 })),
    });
    vi.stubGlobal('fetch', fake.api);
    render(remote(i18n, PATH));
    expect(await screen.findByText(t('result.grade.good'))).toBeTruthy();
    expect(screen.getByText('89 %')).toBeTruthy();
    expect(fake.callsTo('POST', '/api/attempts')).toHaveLength(0);
    // The only thing asked about attempts is how many there are (ASM-069), never an attempt itself.
    expect(fake.calls.filter((c) => c.path.startsWith('/api/attempts/'))).toEqual([]);
  });

  it('R47: without correctAnswer the page says the teacher has not published them', async () => {
    serve(result());
    render(remote(i18n, PATH));
    expect(await screen.findByText(t('result.hiddenTitle'))).toBeTruthy();
  });

  it('ASM-048: a result of an attempt closed by the server says it was submitted when the time ran out', async () => {
    serve(result({ completion: 'expired' }));
    render(remote(i18n, PATH));
    expect(await screen.findByText(t('result.expiredNote'))).toBeTruthy();
  });

  it.each([400, 403, 404, 410])(
    '#993: a result that cannot be opened (%s) is the page of content that cannot be opened, focus on its heading',
    async (status) => {
      serve(() => problem(status, 'NOT_PERMITTED'));
      render(remote(i18n, PATH));
      const heading = await screen.findByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') });
      await vi.waitFor(() => expect(document.activeElement).toBe(heading));
      expect(screen.queryByText(t('result.loadFailed'))).toBeNull();
    },
  );
});

describe('result items (R45, R47)', () => {
  it('R45: an unanswered question is "Nezodpovězeno" with no answer', async () => {
    serve(result());
    render(remote(i18n, PATH));
    const item = await goToQuestion(4, 'Unanswered');
    expect(within(item).getByText(new RegExp(t('result.outcome.unanswered')))).toBeTruthy();
    expect(within(item).getAllByText(t('result.notMatched'))).toHaveLength(2);
  });

  it('R47: without correctAnswer only the student’s answer is shown, the model outlines nothing', async () => {
    serve(result());
    render(remote(i18n, PATH));
    const multi = await goToQuestion(2, 'Incorrect');
    expect(within(multi).getByText('Ulna')).toBeTruthy();
    expect(within(multi).queryByText(t('result.correctAnswer'))).toBeNull();
    const texture = await goToQuestion(6, 'Incorrect');
    expect(within(texture).getByText(t('result.areaUnnamed', { letter: 'B' }))).toBeTruthy();
    await within(texture).findByTestId('viewer');
    expect(viewerProps.last?.['highlightedArea']).toMatchObject({ letter: 'B' });
    expect(viewerProps.last).not.toHaveProperty('correctArea');
  });

  it('#703: a texture question without an answer does not say the model shows one', async () => {
    const base = result();
    serve(
      result({
        items: base.items.map((item) =>
          item.questionId === 'q6' ? { ...item, answer: null, outcome: 'unanswered', points: 0 } : item,
        ),
      }),
    );
    render(remote(i18n, PATH));
    const item = await goToQuestion(6, 'Unanswered');
    expect(within(item).getByText(t('result.sceneHintUnanswered'))).toBeTruthy();
    expect(within(item).queryByText(t('result.sceneHint'))).toBeNull();
    expect(within(item).getByRole('region', { name: t('result.sceneUnanswered') })).toBeTruthy();
  });

  it('R47: with correctAnswer the correct answer is shown and the texture’s correct area outlined (#40)', async () => {
    const base = result();
    serve(
      result({
        showsCorrectAnswers: true,
        items: base.items.map((item) => {
          switch (item.questionId) {
            case 'q2':
              return { ...item, correctAnswer: { type: 'MULTIPLE_CHOICE', itemIds: ['b1', 'b3'] } };
            case 'q3':
              return {
                ...item,
                correctAnswer: { type: 'OPEN_TEXT', acceptableAnswers: ['femur', 'KANAREK-1'], exactMatch: true },
              };
            case 'q4':
              return { ...item, correctAnswer: { type: 'MATCHING', matches: { l1: 'r1', l2: 'r2' } } };
            case 'q6':
              return { ...item, correctAnswer: { type: 'TEXTURE_CLICK', letter: 'C', areaName: 'trochanter' } };
            default:
              return item;
          }
        }),
      }),
    );
    render(remote(i18n, PATH));
    expect(await screen.findByText(t('result.score'))).toBeTruthy();
    expect(screen.queryByText(t('result.hiddenTitle'))).toBeNull();
    const multi = await goToQuestion(2, 'Incorrect');
    const rightOnes = [...multi.querySelectorAll('li[data-right]')].map((li) => li.firstElementChild?.textContent);
    expect(rightOnes).toEqual(['Femur', 'Fibula']);
    const open = await goToQuestion(3, 'Correct');
    expect(within(open).getByText(new RegExp('KANAREK-1'))).toBeTruthy();
    expect(within(open).getByText(new RegExp(t('result.exactMatch')))).toBeTruthy();
    const matching = await goToQuestion(4, 'Unanswered');
    expect(within(matching).getByRole('columnheader', { name: t('result.correctMatch') })).toBeTruthy();
    expect(within(matching).getByRole('cell', { name: 'm. gluteus medius' })).toBeTruthy();
    // #320: the matching table scrolls at 320 px in a named region the keyboard reaches
    const region = within(matching).getByRole('region', { name: t('result.matchingTable') });
    expect(region.tabIndex).toBe(0);
    // named by the table's own caption, like the other tables (the table and the region carry the same name)
    expect(region.contains(within(matching).getByRole('table', { name: t('result.matchingTable') }))).toBe(true);
    expect(region.getAttribute('aria-labelledby')).toBe(region.querySelector('caption')?.id);
    const texture = await goToQuestion(6, 'Incorrect');
    await within(texture).findByTestId('viewer');
    // The outline comes only from correctAnswer's letter → that letter's colour in the attempt.
    expect(viewerProps.last?.['correctArea']).toEqual({ textureId: 't-oblasti', color: '#ff0000' });
    // #251: the result shows the question's texture too, with the selection and the outline drawn on it.
    expect(viewerProps.last?.['activeTextureId']).toBe('t-oblasti');
    expect(viewerProps.last?.['mode']).toBe('quiz');
    expect(within(texture).getByText(t('result.correctAnswer')).nextElementSibling!.textContent).toBe(
      'Oblast C: trochanter',
    );
  });

  it('S12: texts of the snapshot and of the answer are plain text', async () => {
    const base = result();
    const hostile = '<img src=x onerror="window.__x=1">';
    serve(
      result({
        items: base.items.map((item) =>
          item.questionId === 'q3'
            ? {
                ...item,
                question: { ...item.question, questionText: hostile },
                answer: { type: 'OPEN_TEXT', text: hostile },
              }
            : item,
        ),
      }),
    );
    const { container } = render(remote(i18n, PATH));
    const open = await goToQuestion(3, 'Correct');
    expect(within(open).getAllByText(hostile)).toHaveLength(2);
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('#671: the name of the correct area (ASM-071)', () => {
  const NAME = 'caput femoris';
  const OWN = 'trochanter minor';
  const answered = (extra: Record<string, unknown> = {}) => {
    const base = result();
    return result({
      ...extra,
      items: base.items.map((item) => (item.questionId === 'q6' ? { ...item, answerAreaName: OWN } : item)),
    });
  };
  const withKey = (areaName?: string) => {
    const base = answered();
    return result({
      showsCorrectAnswers: true,
      items: base.items.map((item) =>
        item.questionId === 'q6'
          ? {
              ...item,
              correctAnswer: { type: 'TEXTURE_CLICK', letter: 'C', ...(areaName === undefined ? {} : { areaName }) },
            }
          : item,
      ),
    });
  };
  const answerOf = (item: HTMLElement, term: string) => within(item).getByText(term).nextElementSibling!.textContent;

  for (const lng of ['cs', 'en'] as const) {
    it(`${lng}: each name stands after its own letter`, async () => {
      await i18n.changeLanguage(lng);
      try {
        serve(withKey(NAME));
        render(remote(i18n, PATH));
        const item = await goToQuestion(6, 'Incorrect');
        expect(answerOf(item, t('result.correctAnswer'))).toBe(lng === 'cs' ? `Oblast C: ${NAME}` : `Area C: ${NAME}`);
        expect(answerOf(item, t('result.answer'))).toBe(lng === 'cs' ? `Oblast B: ${OWN}` : `Area B: ${OWN}`);
        expect(item.querySelectorAll('[lang]')).toHaveLength(0);
        // the names alone are isolated from the direction of the line
        expect([...item.querySelectorAll('bdi')].map((e) => e.textContent)).toEqual([OWN, NAME]);
      } finally {
        await i18n.changeLanguage('cs');
      }
    });
  }

  it('a name is shown as the data it is: braces, tags and length stay as written', async () => {
    const odd = `{letter} <b>os</b> ${'processus'.repeat(20)}`;
    serve(withKey(odd));
    render(remote(i18n, PATH));
    const item = await goToQuestion(6, 'Incorrect');
    expect(answerOf(item, t('result.correctAnswer'))).toBe(`Oblast C: ${odd}`);
    expect([...item.querySelectorAll('bdi')].map((e) => e.textContent)).toEqual([OWN, odd]);
    expect(item.querySelector('b')).toBeNull();
  });

  it('without a name the page says so in words after the letter', async () => {
    serve(withKey());
    render(remote(i18n, PATH));
    const item = await goToQuestion(6, 'Incorrect');
    expect(answerOf(item, t('result.correctAnswer'))).toBe('Oblast C: název není k dispozici');
  });

  for (const [reader, extra] of [
    ['the student', {}],
    ['a teacher reading it', { userName: 'Bart' }],
  ] as const) {
    it(`#877, ${reader}: with the answers hidden the own area is still named, no correct answer`, async () => {
      serve(answered(extra));
      render(remote(i18n, PATH));
      const item = await goToQuestion(6, 'Incorrect');
      expect(answerOf(item, t('result.answer'))).toBe(`Oblast B: ${OWN}`);
      expect(within(item).queryByText(t('result.correctAnswer'))).toBeNull();
      expect(item.textContent).not.toContain(NAME);
    });

    it(`#877, ${reader}: with the answers shown both areas are named`, async () => {
      const shown = withKey(NAME);
      serve({ ...shown, ...extra });
      render(remote(i18n, PATH));
      const item = await goToQuestion(6, 'Incorrect');
      expect(answerOf(item, t('result.answer'))).toBe(`Oblast B: ${OWN}`);
      expect(answerOf(item, t('result.correctAnswer'))).toBe(`Oblast C: ${NAME}`);
    });
  }

  it('#877: an older answer without a readable name keeps its letter, and no answer stays "no answer"', async () => {
    serve(result());
    render(remote(i18n, PATH));
    const item = await goToQuestion(6, 'Incorrect');
    expect(answerOf(item, t('result.answer'))).toBe('Oblast B: název není k dispozici');
    cleanup();
    const base = result();
    serve(
      result({
        items: base.items.map((i) =>
          i.questionId === 'q6' ? { ...i, answer: null, outcome: 'unanswered', points: 0 } : i,
        ),
      }),
    );
    render(remote(i18n, PATH));
    expect(answerOf(await goToQuestion(6, 'Unanswered'), t('result.answer'))).toBe(t('result.noAnswer'));
  });

  it('the name is not handed to the model and no request or console line carries it', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m));
    const fake = fakeApi({ 'GET /api/results/r1': () => json(withKey(NAME)) });
    vi.stubGlobal('fetch', fake.api);
    render(remote(i18n, PATH));
    const item = await goToQuestion(6, 'Incorrect');
    await within(item).findByTestId('viewer');
    expect(JSON.stringify(viewerProps.last)).not.toContain(NAME);
    expect(JSON.stringify(viewerProps.last)).not.toContain(OWN);
    expect(JSON.stringify(fake.calls)).not.toContain(NAME);
    expect(JSON.stringify(logs.flatMap((l) => l.mock.calls))).not.toContain(NAME);
    for (const l of logs) l.mockRestore();
  });

  it('the client keeps no result after its page is left: the next visit shows only what the server says then', async () => {
    const queryClient = testQueryClient();
    serve(withKey(NAME));
    const first = render(remote(i18n, PATH, queryClient));
    await goToQuestion(6, 'Incorrect');
    first.unmount();
    const kept = () =>
      JSON.stringify(
        queryClient
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      );
    await vi.waitFor(() => expect(kept()).not.toContain(NAME));
    // the author has hidden the answers meanwhile: nothing of the old reading is shown while the new one is on its way
    let answer: (r: Response) => void = () => {};
    const second = fakeApi({ 'GET /api/results/r1': () => new Promise<Response>((r) => (answer = r)) });
    vi.stubGlobal('fetch', second.api);
    render(remote(i18n, PATH, queryClient));
    await vi.waitFor(() => expect(second.callsTo('GET', '/api/results/r1')).toHaveLength(1));
    expect(screen.queryByText(t('result.score'))).toBeNull();
    expect(document.body.textContent).not.toContain(NAME);
    await act(async () => answer(json(result())));
    expect(await screen.findByText(t('result.hiddenTitle'))).toBeTruthy();
    expect(document.body.textContent).not.toContain(NAME);
  });
});

describe('#638: a read in the background that fails keeps the loaded result', () => {
  const readAgain = async (status: number) => {
    serve(result());
    const client = testQueryClient();
    render(remote(i18n, PATH, client));
    const name = t('result.heading', { name: 'Kosti stehna' });
    await screen.findByRole('heading', { level: 1, name });
    serve(() => new Response(JSON.stringify({ type: 'x', title: 'x', status, code: 'X' }), { status }));
    await act(async () => {
      await client.refetchQueries();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    return name;
  };

  it('503: the result stays', async () => {
    const name = await readAgain(503);
    expect(screen.getByRole('heading', { level: 1, name })).toBeTruthy();
    expect(screen.queryByText(t('result.loadFailed'))).toBeNull();
  });

  it.each([403, 404])('%s: the result is not there any more', async (status) => {
    await readAgain(status);
    expect(await screen.findByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') })).toBeTruthy();
  });
});

describe('#638: a result once said to be gone stays gone until a read succeeds', () => {
  const open = async () => {
    const client = testQueryClient();
    serve(result());
    render(remote(i18n, PATH, client));
    await screen.findByRole('heading', { level: 1, name: t('result.heading', { name: 'Kosti stehna' }) });
    const read = () =>
      act(async () => {
        await client.refetchQueries();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    const answer = async (status: number) => {
      serve(
        status === 200
          ? result()
          : () => new Response(JSON.stringify({ type: 'x', title: 'x', status, code: 'X' }), { status }),
      );
      await read();
    };
    return { answer, read };
  };

  it.each([403, 404])(
    '%s, then an outage: nothing of it comes back; a later successful read shows it',
    async (status) => {
      const { answer, read } = await open();
      await answer(status);
      expect(
        screen.queryByRole('heading', { level: 1, name: t('result.heading', { name: 'Kosti stehna' }) }),
      ).toBeNull();
      await answer(503);
      await read();
      expect(
        screen.queryByRole('heading', { level: 1, name: t('result.heading', { name: 'Kosti stehna' }) }),
      ).toBeNull();
      await answer(200);
      expect(
        screen.queryByRole('heading', { level: 1, name: t('result.heading', { name: 'Kosti stehna' }) }),
      ).toBeTruthy();
    },
  );
});

describe('QZ-094: the place in the text', () => {
  const placed = () => {
    const body = result({ chapterId: 'c1', chapterName: 'Dolní končetina' });
    const textPlace = { chapterId: 'c1', subchapterId: 's-1', subchapterName: 'Stehenní kost' };
    return { ...body, items: body.items.map((item, i) => (i === 1 ? { ...item, textPlace } : item)) };
  };

  it('links the subchapter where the server names one, else the chapter', async () => {
    serve(placed());
    render(remote(i18n, PATH));
    const article = await goToQuestion(2, 'Incorrect');
    const link = within(article).getByRole('link', { name: t('result.textPlace', { name: 'Stehenní kost' }) });
    expect(link.getAttribute('href')).toBe('/chapters/c1?subchapter=s-1');
    expect(
      within(article).queryByRole('link', { name: t('result.openChapter', { name: 'Dolní končetina' }) }),
    ).toBeNull();
    const other = await goToQuestion(4, 'Unanswered');
    expect(
      within(other).getByRole('link', { name: t('result.openChapter', { name: 'Dolní končetina' }) }),
    ).toBeTruthy();
  });

  it('keeps the question in the address, so Back from the chapter returns to it', async () => {
    serve(placed());
    render(remote(i18n, PATH));
    await goToQuestion(2, 'Incorrect');
    expect(currentLocation()).toBe(`${PATH}?question=2`);
    cleanup();
    render(remote(i18n, `${PATH}?question=2`));
    const article = await screen.findByRole('article');
    expect(within(article).getByRole('link', { name: t('result.textPlace', { name: 'Stehenní kost' }) })).toBeTruthy();
  });
});
