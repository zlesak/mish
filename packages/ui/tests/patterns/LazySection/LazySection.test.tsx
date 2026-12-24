// #527: a part whose code does not arrive is replaced by a message with a retry, not by the next boundary.
import { Component, useEffect, useState, type ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { FAILURE_EVENT } from '@mish/rum/failure';
import { LazySection } from '../../../src/patterns/LazySection/LazySection';
import { lazyRetry } from '../../../src/patterns/LazySection/lazyRetry';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ language: 'cs' });
});
const t = (key: string) => i18n.t(`common:lazyFailed.${key}`);

class Outer extends Component<{ children: ReactNode }, { error?: string }> {
  override state: { error?: string } = {};
  static getDerivedStateFromError(error: Error) {
    return { error: error.message };
  }
  override render() {
    return this.state.error ? <p>outer: {this.state.error}</p> : this.props.children;
  }
}
const view = (children: ReactNode) =>
  render(
    <I18nextProvider i18n={i18n}>
      <Outer>{children}</Outer>
    </I18nextProvider>,
  );

const Part = () => <p>the part</p>;
const chunkError = () =>
  Object.assign(new Error('Loading chunk 3 failed: https://app/x.js'), { name: 'ChunkLoadError' });

/** A part that arrives only when `network.up`; counts the requests. */
function part(component: () => ReactNode = Part) {
  const network = { up: false, requests: 0 };
  const Lazy = lazyRetry(async () => {
    network.requests++;
    if (!network.up) throw chunkError();
    return { default: component };
  });
  return { network, Lazy };
}

const failures: unknown[] = [];
const collect = (event: Event) => failures.push((event as CustomEvent).detail);
beforeAll(() => window.addEventListener(FAILURE_EVENT, collect));
afterEach(() => {
  failures.length = 0;
  vi.restoreAllMocks();
  delete (globalThis as { __FEDERATION__?: unknown }).__FEDERATION__;
});
// React logs every caught error.
const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);

describe('LazySection', () => {
  it('#667: parts that have a name say which one is missing', async () => {
    quiet();
    const first = part();
    const second = part();
    view(
      <>
        <LazySection name="Kvízy">
          <first.Lazy />
        </LazySection>
        <LazySection name="Přístup">
          <second.Lazy />
        </LazySection>
      </>,
    );
    for (const name of ['Kvízy', 'Přístup']) {
      const title = i18n.t('common:lazyFailed.partTitle', { part: name });
      expect(title).toContain(name);
      expect(await screen.findByText(title)).toBeDefined();
    }
  });

  it('shows the message in place of the part, keeps the input and reports the error class only', async () => {
    quiet();
    const { Lazy } = part();
    view(
      <>
        <input defaultValue="my text" />
        <LazySection fallback={<p>loading</p>}>
          <Lazy />
        </LazySection>
      </>,
    );
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(t('title'));
    expect(alert.textContent).not.toContain(t('text'));
    expect(screen.getByDisplayValue('my text')).toBeDefined();
    expect(screen.queryByRole('button', { name: t('close') })).toBeNull();
    expect(document.activeElement).toBe(document.body);
    expect(failures).toEqual([{ kind: 'chunk', errorName: 'ChunkLoadError' }]);
  });

  it('leaves what a part holding input of its own throws to the next boundary, after a failed load too', async () => {
    quiet();
    let holds = false;
    function Typed() {
      const [broken, setBroken] = useState(false);
      if (broken) throw new TypeError('render bug');
      return <button onClick={() => setBroken(true)}>the part</button>;
    }
    const { network, Lazy } = part(Typed);
    network.up = true;
    view(
      <LazySection holdsInput={() => holds}>
        <Lazy />
      </LazySection>,
    );
    await screen.findByText('the part');
    holds = true;
    await userEvent.click(screen.getByRole('button', { name: 'the part' }));
    await screen.findByText('outer: render bug');
  });

  it('keeps the keyboard on the retry when it is clicked (Safari would give it to the page)', async () => {
    quiet();
    const { Lazy } = part();
    view(
      <LazySection>
        <Lazy />
      </LazySection>,
    );
    await screen.findByRole('alert');
    const retry = screen.getByRole('button', { name: t('retry') });
    expect(fireEvent.mouseDown(retry)).toBe(false);
    expect(document.activeElement).toBe(retry);
  });

  it('asks for the code again on every retry, announces each failure, then shows the part with the keyboard', async () => {
    quiet();
    const user = userEvent.setup();
    const { network, Lazy } = part();
    view(
      <LazySection>
        <Lazy />
      </LazySection>,
    );
    const retry = await screen.findByRole('button', { name: t('retry') });
    expect(screen.queryByText(t('text'))).toBeNull();
    const before = network.requests;
    await user.click(retry);
    const announced = await screen.findByText(t('text'));
    expect(network.requests).toBe(before + 1);
    expect(document.activeElement).toBe(retry);
    await user.click(retry);
    await waitFor(() => expect(screen.getByText(t('text'))).not.toBe(announced));
    expect(network.requests).toBe(before + 2);

    network.up = true;
    await user.click(retry);
    const shown = await screen.findByText('the part');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement).toBe(shown.parentElement);
    expect(failures).toHaveLength(1);
  });

  it('keeps the state of a loaded part when another message for it is retried', async () => {
    quiet();
    const user = userEvent.setup();
    let mounts = 0;
    const { network, Lazy } = part(function Counted() {
      useEffect(() => void mounts++, []);
      return <p>the part</p>;
    });
    function Two() {
      const [n, setN] = useState(0);
      return (
        <>
          <button onClick={() => setN(n + 1)}>again</button>
          <LazySection>
            <Lazy />
          </LazySection>
          <LazySection>
            <Lazy />
          </LazySection>
        </>
      );
    }
    view(<Two />);
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));
    network.up = true;
    await user.click(screen.getAllByRole('button', { name: t('retry') })[0]!);
    await screen.findByText('the part');
    await user.click(screen.getByRole('button', { name: t('retry') }));
    await waitFor(() => expect(screen.getAllByText('the part')).toHaveLength(2));
    const settled = mounts;
    await user.click(screen.getByRole('button', { name: 'again' }));
    expect(mounts).toBe(settled);
  });

  it('forgets the rejected loads of the Module Federation share scope, which the runtime would keep', async () => {
    quiet();
    const rejected = Promise.reject(new Error('gone'));
    rejected.catch(() => undefined);
    const failed = { loading: rejected };
    const inFlight = { loading: new Promise(() => undefined) };
    (globalThis as { __FEDERATION__?: unknown }).__FEDERATION__ = {
      __SHARE__: { shell: { default: { '@mish/ui/select-dialog': { a: failed }, react: { b: inFlight } } } },
    };
    const { Lazy } = part();
    view(
      <LazySection>
        <Lazy />
      </LazySection>,
    );
    await screen.findByRole('alert');
    expect('loading' in failed).toBe(false);
    expect('loading' in inFlight).toBe(true);
  });

  it('stays when the runtime keeps its shares in a shape it does not know', async () => {
    quiet();
    (globalThis as { __FEDERATION__?: unknown }).__FEDERATION__ = { __SHARE__: { a: { b: { c: { d: null } } } } };
    const { Lazy } = part();
    view(
      <LazySection>
        <Lazy />
      </LazySection>,
    );
    await screen.findByRole('alert');
    expect(failures).toEqual([{ kind: 'chunk', errorName: 'ChunkLoadError' }]);
  });

  // The flag is set by the tests above: an earlier load has failed.
  it.each([
    ['nothing', undefined, 'NonError'],
    ['an error of another kind', new TypeError('half built'), 'TypeError'],
  ])('reports a load that rejects with %s', async (_, reason, errorName) => {
    quiet();
    const Other = lazyRetry<typeof Part>(() => Promise.reject(reason));
    view(
      <LazySection>
        <Other />
      </LazySection>,
    );
    await screen.findByRole('alert');
    expect(failures).toEqual([{ kind: 'chunk', errorName }]);
  });

  // What a browser does after a shared chunk failed: the module that imports it stays half built.
  it.each([
    ['gives no component', async () => ({ default: undefined as unknown as typeof Part })],
    ['throws while it is evaluated', () => Promise.reject(new TypeError('x is undefined'))],
    ['rejects with nothing', () => Promise.reject(undefined)],
    [
      'throws while it renders',
      async () => ({
        default: (): ReactNode => {
          throw new TypeError('x is undefined');
        },
      }),
    ],
  ])('keeps the page when, after a failed load, the retried part %s', async (_, broken) => {
    quiet();
    const user = userEvent.setup();
    let requests = 0;
    const Lazy = lazyRetry<typeof Part>(() =>
      requests++ === 0 ? Promise.reject(chunkError()) : (broken() as Promise<{ default: typeof Part }>),
    );
    view(
      <>
        <input defaultValue="my text" />
        <LazySection>
          <Lazy />
        </LazySection>
      </>,
    );
    const retry = await screen.findByRole('button', { name: t('retry') });
    await user.click(retry);
    await screen.findByText(t('text'));
    await user.click(screen.getByRole('button', { name: t('retry') }));
    await screen.findByText(t('text'));
    expect(screen.getByDisplayValue('my text')).toBeDefined();
    expect(screen.queryByText(/outer:/)).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t('retry') }));
  });

  it('shows the failure of a dialog that cannot be closed over the page, with the keyboard on its retry', async () => {
    quiet();
    const { Lazy } = part();
    view(
      <LazySection floating>
        <Lazy />
      </LazySection>,
    );
    const retry = await screen.findByRole('button', { name: t('retry') });
    expect(document.activeElement).toBe(retry);
    expect(screen.queryByRole('button', { name: t('close') })).toBeNull();
  });

  it('asks again for a module that threw while it was evaluated once another load had failed', async () => {
    quiet();
    const user = userEvent.setup();
    const first = part();
    view(
      <LazySection>
        <first.Lazy />
      </LazySection>,
    );
    await screen.findByRole('alert');
    cleanup();
    let whole = false;
    const Later = lazyRetry(async () => {
      if (!whole) throw new TypeError('half-built module');
      return { default: Part };
    });
    view(
      <LazySection>
        <Later />
      </LazySection>,
    );
    const retry = await screen.findByRole('button', { name: t('retry') });
    whole = true;
    await user.click(retry);
    expect(await screen.findByText('the part')).toBeDefined();
  });
});
