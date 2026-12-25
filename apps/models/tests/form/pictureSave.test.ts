import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@mish/api-client';
import type { Model } from '@mish/api-client/models';
import { holdsPicture } from '../../src/form/details';
import { pictureAfterFiles, writeWithPicture, type PictureWrite } from '../../src/form/pictureSave';

const refusal = (status: number, code: string, pointer?: string) =>
  new ApiError({ type: 'x', title: code, status, code, ...(pointer ? { errors: [{ code: 'X', pointer }] } : {}) });
const sent = { pictureId: 'p1', view: null };
const tree = (id: string, main: string) => ({ id, relatedFiles: [{ id: main, senseType: 'MAIN_TEXTURE' }] });
const found = (version: number) => ({ id: 'm9', version, model: tree('obj', 'jpg') }) as unknown as Model;

function write(over: Partial<PictureWrite<string>>) {
  const run = {
    shot: { input: sent },
    files: false,
    version: 3,
    only: false,
    put: vi.fn(async () => 'stored'),
    read: vi.fn(async () => found(3)),
    redraw: vi.fn(async () => ({ input: { pictureId: 'p2', view: null } })),
    forget: vi.fn(),
    onShot: vi.fn(),
    ...over,
  };
  return { ...run, result: writeWithPicture(run) };
}

describe('writeWithPicture', () => {
  it.each([
    ['the picture itself', refusal(422, 'VALIDATION_FAILED', '/picture/pictureId')],
    ['files still processed', refusal(409, 'MODEL_PROCESSING')],
  ])('refused for %s, saves without it and forgets the upload', async (_, error) => {
    const put = vi.fn(async (): Promise<string> => 'stored').mockRejectedValueOnce(error);
    const run = write({ put });
    await expect(run.result).resolves.toBe('stored');
    expect(put.mock.calls).toEqual([[sent], [undefined]]);
    expect(run.forget).toHaveBeenCalledOnce();
    expect(run.onShot).toHaveBeenLastCalledWith({ failed: true, quota: undefined });
  });

  it('with new files, MODEL_PROCESSING is the refusal of the save', async () => {
    const error = refusal(409, 'MODEL_PROCESSING');
    const run = write({ files: true, put: vi.fn(async () => Promise.reject(error)) });
    await expect(run.result).rejects.toBe(error);
    expect(run.put).toHaveBeenCalledOnce();
  });

  it('sends nothing more when the picture was all there was', async () => {
    const put = vi
      .fn(async (): Promise<string> => 'stored')
      .mockRejectedValueOnce(refusal(422, 'VALIDATION_FAILED', '/picture/pictureId'));
    const run = write({ only: true, put });
    await expect(run.result).rejects.toMatchObject({ code: 'PICTURE_FAILED' });
    expect(put).toHaveBeenCalledOnce();
  });

  it('draws again from the files of the same version', async () => {
    const put = vi.fn(async (): Promise<string> => 'stored').mockRejectedValueOnce(refusal(409, 'VERSION_CONFLICT'));
    const run = write({ put });
    await expect(run.result).resolves.toBe('stored');
    expect(put.mock.calls[1]).toEqual([{ pictureId: 'p2', view: null }, found(3).model]);
  });

  it('leaves the change of someone else alone: nothing drawn, nothing sent again', async () => {
    const error = refusal(409, 'VERSION_CONFLICT');
    const run = write({ put: vi.fn(async () => Promise.reject(error)), read: vi.fn(async () => found(4)) });
    await expect(run.result).rejects.toBe(error);
    expect(run.redraw).not.toHaveBeenCalled();
    expect(run.put).toHaveBeenCalledOnce();
  });

  it('says "not saved", not "changed", when the version cannot be read', async () => {
    const run = write({
      put: vi.fn(async () => Promise.reject(refusal(409, 'VERSION_CONFLICT'))),
      read: vi.fn(async () => Promise.reject(new TypeError('network'))),
    });
    await expect(run.result).rejects.toMatchObject({ code: 'NOT_SAVED' });
    expect(run.redraw).not.toHaveBeenCalled();
  });
});

describe('pictureAfterFiles', () => {
  const held = { id: 'm9', pictureId: 'old', pictureView: { position: [1, 1, 1], target: [0, 0, 0] } } as Model;
  const after = (id: string, main: string) =>
    pictureAfterFiles(held, tree('obj', 'jpg') as never, tree(id, main) as never, undefined);

  it('keeps the picture of the same model file and main texture', () => expect(after('obj', 'jpg')).toBe(held));

  it('drops the picture of another main texture, not the view', () =>
    expect(after('obj', 'png')).toEqual({ ...held, pictureId: null }));

  it('drops both with another model file', () =>
    expect(after('obj2', 'jpg')).toEqual({ ...held, pictureId: null, pictureView: null }));

  it('has the picture that was sent with the files', () =>
    expect(pictureAfterFiles(held, tree('obj', 'jpg') as never, tree('obj2', 'jpg') as never, sent)).toMatchObject({
      pictureId: 'p1',
      pictureView: null,
    }));
});

describe('holdsPicture', () => {
  it('tells a stored save with its picture from one without it', () => {
    expect(holdsPicture({ pictureId: 'p1' } as Model, sent)).toBe(true);
    expect(holdsPicture({ pictureId: 'other' } as Model, sent)).toBe(false);
    expect(holdsPicture({} as Model, undefined)).toBe(true);
  });
});
