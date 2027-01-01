// @vitest-environment jsdom
// #1058: the word searched in the list of chapters is gone to only on an arrival whose address names no place. An
// address with a subchapter or a fragment (a reload, Back from a quiz, a link to a place) is searched again, and the
// reader stays where it says.
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, loadI18n, remote } from '../render';

vi.mock('../../src/reader/SceneView', () => ({ default: () => null }));
/** What moves the reader to an occurrence. */
const reveal = vi.hoisted(() => vi.fn());
vi.mock('../../src/reader/revealInText', () => ({ revealInText: reveal }));

const header = (id: string, text: string) => ({ id, type: 'header', data: { text, level: 1 } });
const paragraph = (id: string, text: string) => ({ id, type: 'paragraph', data: { text } });
const chapter = {
  id: 'c1',
  name: 'Stehenní kost',
  version: 1,
  state: 'published',
  content: {
    blocks: [
      header('s1', 'Hlavice'),
      paragraph('p1', 'Nic zvláštního.'),
      header('s2', 'Krček'),
      paragraph('p2', 'Tady je chocholík. <a href="/chapters/c1?subchapter=s3">dál</a>'),
      header('s3', 'Tělo'),
      paragraph('p3', 'Konec.'),
    ],
  },
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`chapters:${key}`, options);
const shown = (title: string) => screen.findByRole('region', { name: t('reader.text', { title }) });
const bar = () => screen.queryByRole('button', { name: t('reader.search.end') });

beforeAll(async () => {
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), 'https://app');
    if (pathname === '/api/chapters/c1') return json(chapter);
    if (pathname === '/api/models/batch') return json([]);
    if (pathname === '/api/quizzes') return json({ elements: [], total: 0 });
    return json({ type: 'about:blank', title: 'x', status: 404, code: 'NOT_FOUND' }, 404);
  });
});
afterEach(() => {
  cleanup();
  reveal.mockClear();
});

const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

/** The three ways of the reader's own to another subchapter. */
const leave = {
  'a segment of the progress': () => userEvent.click(screen.getByRole('button', { name: /Tělo/ })),
  'Obsah kapitoly': async () => {
    await userEvent.click(screen.getByRole('button', { name: t('reader.toc.open') }));
    const list = await screen.findByRole('list', { name: t('reader.toc.list') });
    await userEvent.click(within(list).getByRole('button', { name: /Tělo/ }));
  },
  'a link in the text': () => userEvent.click(screen.getByRole('link', { name: 'dál' })),
};
const press = (key: 'next' | 'previous') =>
  userEvent.click(screen.getByRole('button', { name: t(`reader.search.${key}`) }));
const movedTimes = async (times: number) => vi.waitFor(() => expect(reveal).toHaveBeenCalledTimes(times));

describe('#1058 the searched word and the place the address names', () => {
  it.each(Object.entries(leave))(
    'after the jump and after "next" the reader leaves by %s and stays',
    async (_way, go) => {
      // The word also where the reader goes: "Obsah kapitoly" lists only what the search found.
      const end = chapter.content.blocks.at(-1)!;
      chapter.content.blocks[chapter.content.blocks.length - 1] = paragraph('p3', 'Konec u chocholíku.');
      onTestFinished(() => void (chapter.content.blocks[chapter.content.blocks.length - 1] = end));
      render(remote(i18n, '/chapters/c1?q=chocholik'));
      await shown('Krček');
      await movedTimes(1);
      const leaveAndStay = async (times: number) => {
        await go();
        await shown('Tělo');
        await pause();
        expect(currentLocation()).toContain('subchapter=s3');
        expect(reveal).toHaveBeenCalledTimes(times);
      };
      await leaveAndStay(1);
      await press('next');
      await movedTimes(2);
      await press('next');
      await shown('Krček');
      await movedTimes(3);
      await leaveAndStay(3);
      await press('previous');
      await movedTimes(4);
      await press('previous');
      await shown('Krček');
      await movedTimes(5);
    },
  );

  it('from the list: to the match, with the bar', async () => {
    render(remote(i18n, '/chapters/c1?q=chocholik'));
    await shown('Krček');
    await vi.waitFor(() => expect(bar()).not.toBeNull());
    expect(currentLocation()).toContain('subchapter=s2');
    await vi.waitFor(() => expect(reveal).toHaveBeenCalled());
  });

  it.each([
    ['a reload, or Back from the quiz', '/chapters/c1?q=chocholik&subchapter=s2'],
    ['a link to a place', '/chapters/c1?q=chocholik#content-s2'],
  ])('%s: searched with the bar, the reader not moved until asked', async (_case, address) => {
    render(remote(i18n, address));
    await shown('Krček');
    await vi.waitFor(() => expect(bar()).not.toBeNull());
    await pause();
    expect(reveal).not.toHaveBeenCalled();
    // Reading on is not undone by the match left behind.
    await userEvent.click(screen.getByRole('button', { name: /Tělo/ }));
    await shown('Tělo');
    await pause();
    expect(currentLocation()).toContain('subchapter=s3');
    // "Next" goes to the match, also when it is the only one.
    await userEvent.click(screen.getByRole('button', { name: t('reader.search.next') }));
    await shown('Krček');
    await movedTimes(1);
    // The same one asked for again.
    await press('next');
    await movedTimes(2);
  });

  it('a reload on a subchapter without the word stays there; the search is kept', async () => {
    render(remote(i18n, '/chapters/c1?q=chocholik&subchapter=s3'));
    await shown('Tělo');
    await pause();
    expect(currentLocation()).toContain('subchapter=s3');
    expect(reveal).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: t('reader.toc.open') }));
    expect(await screen.findByDisplayValue('chocholik')).toBeTruthy();
  });
});
