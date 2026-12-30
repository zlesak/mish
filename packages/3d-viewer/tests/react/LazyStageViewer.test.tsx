import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The stage as hosts get it: its code comes on demand. What the stage itself does is StageViewer.test.tsx.
const props = { model: { url: '/stage/model.glb' }, shot: { size: 1 }, label: 'Model' };

/** A fresh wrapper over `code`, standing in for the chunk. */
async function subject(code: () => object) {
  vi.resetModules();
  vi.doMock('../../src/onDemand', code);
  return (await import('../../src/react/LazyStageViewer')).StageViewer;
}

const loads = () => ({ StageViewer: ({ label }: { label?: string }) => <p>{label}</p> });

afterEach(() => {
  vi.doUnmock('../../src/onDemand');
});

describe('the stage on demand', () => {
  it('draws nothing until its code has come, then the stage with the same props', async () => {
    const StageViewer = await subject(loads);
    const onError = vi.fn();
    const { container } = render(<StageViewer {...props} onError={onError} />);
    expect(container.childElementCount).toBe(0);
    expect(await screen.findByText('Model')).toBeDefined();
    expect(onError).not.toHaveBeenCalled();
  });

  it('code that does not load ends in onError, so the host keeps its poster', async () => {
    const StageViewer = await subject(() => {
      throw new Error('Loading chunk failed');
    });
    const onError = vi.fn();
    const { container } = render(<StageViewer {...props} onError={onError} />);
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(container.childElementCount).toBe(0);
  });

  it('code that did not load is asked for again by the next stage, once for each (#879)', async () => {
    let tries = 0;
    const StageViewer = await subject(() => {
      if (++tries === 1) throw new Error('Loading chunk failed');
      return loads();
    });
    const onError = vi.fn();
    const first = render(<StageViewer {...props} onError={onError} />);
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    first.rerender(<StageViewer {...props} label="Jiný" onError={onError} />);
    expect(tries).toBe(1);
    first.unmount();
    render(<StageViewer {...props} />);
    expect(await screen.findByText('Model')).toBeDefined();
    expect(tries).toBe(2);
  });

  it.each([
    [
      'an export that throws on access',
      () => ({
        get StageViewer(): never {
          throw new ReferenceError("Cannot access 't6' before initialization");
        },
      }),
    ],
    [
      'a stage that throws while it renders',
      () => ({
        StageViewer: () => {
          throw new TypeError('e.x is not a function');
        },
      }),
    ],
  ])('%s ends in onError, not in the page (#879)', async (_, code) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const StageViewer = await subject(code);
    const onError = vi.fn();
    render(
      <>
        <p>the page</p>
        <StageViewer {...props} onError={onError} />
      </>,
    );
    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(screen.getByText('the page')).toBeDefined();
  });
});
