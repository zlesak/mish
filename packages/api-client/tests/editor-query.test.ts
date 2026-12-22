import { focusManager, onlineManager, QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { editorQuery, editorQueryKey } from '../src/editor-query';

const pageKey = ['/api/chapters/c1'];
const editorKey = editorQueryKey(pageKey);

let version: number;
let client: QueryClient;
const read = vi.fn(async () => ({ version }));
/** An editor on the page: its observer, unmounted by the returned function. */
const openEditor = () => {
  const observer = new QueryObserver(client, { ...editorQuery(editorKey), queryFn: read });
  return { observer, leave: observer.subscribe(() => undefined) };
};
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  version = 1;
  read.mockClear();
  client = new QueryClient();
  client.mount();
});
afterEach(() => {
  client.unmount();
  client.clear();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});

describe('editorQuery (#523: the object an editor holds)', () => {
  it('focus, reconnect and a page reading the same object leave the editor’s copy alone', async () => {
    const { observer, leave } = openEditor();
    await settled();
    version = 2;
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
    await client.fetchQuery({ queryKey: pageKey, queryFn: async () => ({ version }) });
    await settled();
    expect(read).toHaveBeenCalledTimes(1);
    expect(observer.getCurrentResult().data).toEqual({ version: 1 });
    leave();
  });

  it('invalidating the page’s key (an own save) and a refetch (the conflict’s reload) read the object again', async () => {
    const { observer, leave } = openEditor();
    await settled();
    version = 2;
    await client.invalidateQueries({ queryKey: pageKey });
    expect(observer.getCurrentResult().data).toEqual({ version: 2 });
    version = 3;
    expect((await observer.refetch()).data).toEqual({ version: 3 });
    leave();
  });

  it('a new editor never starts from a cached copy: neither the page’s nor the last editor’s', async () => {
    client.setQueryData(pageKey, { version: 0 });
    const first = openEditor();
    expect(first.observer.getCurrentResult().data).toBeUndefined();
    await settled();
    first.leave();
    await settled();
    version = 2;
    const second = openEditor();
    expect(second.observer.getCurrentResult().data).toBeUndefined();
    await settled();
    expect(second.observer.getCurrentResult().data).toEqual({ version: 2 });
    second.leave();
  });
});
