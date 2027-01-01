import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { queryDefaults } from '@mish/api-client';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModelPicture } from '../src/ModelPicture';
import { ModelThumb } from '../src/ModelThumb';

// Through the real client: the bytes of the answer must arrive as a Blob, the only thing an object URL is made of.
vi.mock('@mish/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/auth')>()),
  authFetch: (url: string, init?: RequestInit) => fetch(url, init),
}));

const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 255]);
let made: Blob[];
let revoked: string[];
const fetchPicture = vi.fn<typeof fetch>();

beforeEach(() => {
  made = [];
  revoked = [];
  fetchPicture.mockImplementation(async () => new Response(bytes, { headers: { 'content-type': 'image/png' } }));
  vi.stubGlobal('fetch', fetchPicture);
  URL.createObjectURL = (value) => {
    if (!(value instanceof Blob)) throw new TypeError('not a Blob');
    made.push(value);
    return `blob:${made.length}`;
  };
  URL.revokeObjectURL = (url) => void revoked.push(url);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchPicture.mockReset();
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const images = (container: HTMLElement) => [...container.querySelectorAll('img')];

describe('ModelPicture', () => {
  it('is a decorative image of the fetched bytes, with its size set before them; the URL is released', async () => {
    const view = render(
      <QueryClientProvider client={client()}>
        <ModelPicture modelId="m1" pictureId="p1" />
      </QueryClientProvider>,
    );
    const [image] = images(view.container);
    expect([image!.getAttribute('alt'), image!.getAttribute('width'), image!.getAttribute('height')]).toEqual([
      '',
      '780',
      '540',
    ]);
    expect([image!.hasAttribute('src'), image!.style.visibility]).toEqual([false, 'hidden']);
    await waitFor(() => expect(image!.getAttribute('src')).toBe('blob:1'));
    expect(String(fetchPicture.mock.calls[0]![0])).toContain('/api/models/m1/pictures/p1');
    expect([made[0]!.size, image!.style.visibility]).toEqual([bytes.length, '']);
    view.unmount();
    expect(revoked).toEqual(['blob:1']);
  });

  it('asks once for a model that several places show', async () => {
    const view = render(
      <QueryClientProvider client={client()}>
        <ModelPicture modelId="m1" pictureId="p1" />
        <ModelPicture modelId="m1" pictureId="p1" />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(images(view.container).every((image) => image.hasAttribute('src'))).toBe(true));
    expect(fetchPicture).toHaveBeenCalledTimes(1);
  });

  it('asks only once it is near the screen', async () => {
    let show: (near: boolean) => void = () => undefined;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          show = (near) => callback([{ isIntersecting: near }]);
        }
        observe() {}
        disconnect() {}
      },
    );
    const view = render(
      <QueryClientProvider client={client()}>
        <ModelPicture modelId="m1" pictureId="p1" />
      </QueryClientProvider>,
    );
    show(false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchPicture).not.toHaveBeenCalled();
    show(true);
    await waitFor(() => expect(images(view.container)[0]!.hasAttribute('src')).toBe(true));
  });

  it('a picture the server fails on is asked for twice, not four times (#879)', async () => {
    fetchPicture.mockImplementation(async () => new Response('{"status":500,"code":"X"}', { status: 500 }));
    const queries = new QueryClient({ defaultOptions: { queries: { ...queryDefaults.queries, retryDelay: 0 } } });
    render(
      <QueryClientProvider client={queries}>
        <ModelPicture modelId="m1" pictureId="p1" />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(queries.getQueryCache().getAll()[0]?.state.status).toBe('error'));
    expect(fetchPicture).toHaveBeenCalledTimes(2);
  });

  it('a refused picture leaves the image empty and says nothing', async () => {
    fetchPicture.mockImplementation(async () => new Response('{"status":404}', { status: 404 }));
    const view = render(
      <QueryClientProvider client={client()}>
        <ModelPicture modelId="m1" pictureId="p1" />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(fetchPicture).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(images(view.container)[0]!.hasAttribute('src')).toBe(false);
    expect(view.container.textContent).toBe('');
  });
});

// #994: the small picture of the editors.
describe('ModelThumb', () => {
  const show = () =>
    render(
      <QueryClientProvider client={client()}>
        <ModelThumb modelId="m1" pictureId="p1" />
      </QueryClientProvider>,
    );

  it('has the neutral sign where the picture cannot be had', async () => {
    fetchPicture.mockImplementation(async () => new Response(null, { status: 404 }));
    const view = show();
    await waitFor(() => expect(view.container.querySelector('svg')).not.toBeNull());
    expect(images(view.container)).toHaveLength(0);
  });

  it('and where what came is no picture', async () => {
    const view = show();
    await waitFor(() => expect(images(view.container)[0]!.getAttribute('src')).toBe('blob:1'));
    fireEvent.error(images(view.container)[0]!);
    expect(view.container.querySelector('svg')).not.toBeNull();
    expect(images(view.container)).toHaveLength(0);
  });
});
